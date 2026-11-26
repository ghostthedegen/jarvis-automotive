import { useEffect, useRef, useState } from 'react'
import { Scene } from './scene/Scene'
import { Hud } from './ui/Hud'
import { Boot } from './ui/Boot'
import { Ignition } from './ui/Ignition'
import { Diagnostics } from './ui/Diagnostics'
import { Presence } from './ui/Presence'
import { Shell } from './ui/Shell'
import { ScanWorkspace } from './ui/ScanWorkspace'
import { GarageRecords, pickReceiptFile } from './ui/GarageRecords'
import { proposeFromModel, runCommand, useGarage } from './garageStore'
import { matchGarageCommand, type GarageCommand } from './lib/garage/commands'
import { useScan, takeContext, forgetContext, activeCase } from './scanStore'
import { followGarage, useAssistant } from './assistantStore'
import { newRequestId, progressLabel } from './lib/assistant/lifecycle'
import { buildResult, errorResult, garageResult, newResultId, type Result } from './lib/assistant/blocks'
import { currentView, useNav } from './navStore'
import { makeScreenTracker, screenNote } from './lib/assistant/screen'
import { deckShown } from './lib/assistant/layout'
import { matchDisplayCommand, type DisplayCommand } from './lib/assistant/displayCommands'
import { findLast, matchesTarget, search } from './lib/assistant/library'
import { placeLine, showLine } from './lib/assistant/screenSpeech'
import { createAcks, SLOW_ACK_MS } from './lib/assistant/acks'
import { createWalker, type Walker } from './lib/assistant/walkthrough'
import { setControls } from './lib/assistant/controls'
import { Lightbox } from './ui/Visuals'
import { ResearchCard } from './ui/research/ResearchCard'
import { ResearchWorkspace } from './ui/research/ResearchWorkspace'
import { setResearchCommandHandler, useResearch, type ResearchCommand } from './researchStore'
import { attachResearch, researchClient, researchRuntime, setResearchHooks } from './lib/research/live'
import { matchResearchIntent, type ResearchIntent } from './lib/research/intent'
import { failedSections } from './lib/research/state'
import { compactResult } from './lib/research/select'
import { researchWalkSteps } from './lib/research/walk'
import { ackLine, cancelledLine, compactLine, failureLine, presentLine } from './lib/research/lines'
import { announceReady, declineReport, presentReport, queueResearchSpeech } from './lib/research/completion'
import { safeHttpUrl } from './lib/research/url'
import type { ResearchReport } from './lib/research/types'
import { gevRoute, type GevIntent } from './lib/gev/intent'
import { guardGevApi, runGev, showsGlobe } from './lib/gev/runner'
import { gevClient } from './lib/gev/client'
import { openChoices, useGev } from './gevStore'
import { useStore } from './store'
import { startVoice, type Voice, type VoiceMode } from './lib/voice'
import { createSpeaker, currentVoiceName, audible, setVoiceOutput, cancelAllSpeech, playIntro, voiceOutputOn } from './lib/tts'
import { EXPAND_PROMPT, detailRequest, makeDetailTracker, makeSpokenFilter, speakable } from './lib/answer'
import * as sfx from './lib/sfx'
import * as music from './lib/music'
import * as hands from './lib/hands'
import { listenForClap } from './lib/clap'
import * as camera from './lib/camera'
import * as voiceEngine from './lib/voiceEngine'
import { forTool, working } from './lib/fillers'
import { addresser, attentionReply, primeOwnerPhrases, startupGreeting, withoutOwnerName } from './lib/personal'
import {
  ask,
  warm,
  interrupt,
  watchServers,
  watchPanels,
  watchBlades,
  watchCapture,
  watchVisuals,
  watchOpenLink,
  watchGarage,
  watchDenied,
  watchUi,
  watchConnection,
  connectedLabels,
  usingBridge,
  type AskHandlers,
  type Msg,
} from './lib/brain'
import { startAnalyser, micLevel, releaseMic, MicReleasedError } from './lib/audio'
import { voiceAllowed } from './lib/voiceMode'
import { micDecision, HANDOVER_RETRIES, HANDOVER_RETRY_BUSY_MS, HANDOVER_RETRY_MS, RELEASE_AFTER_MS, trayStandbyAvailable } from './lib/voiceStandby'
import { probeCapabilities, readAiStatus } from './lib/capabilities'
import { desktop } from './lib/desktop'
import { env } from './config'
import { REGISTRY } from './lib/visuals/registry'
import { itemsFromText, resolveRequest, summarise } from './lib/visuals/resolve'
import { parseVisualRequest } from './lib/visuals/types'
import { buildLink, describeOpen, matchOpenCommand, openInNewTab, spokenOpen, type WebLink } from './lib/web'
import { attachBridge, beginTrace, mark } from './lib/timing'

/**
 * The conversation.
 *
 * This used to be a sequential loop — greet, await a capture, await an answer,
 * repeat — with the microphone opened and closed around each step. That shape
 * cannot be interrupted: while it is awaiting the answer, nothing is listening,
 * so there is no way for the user to get a word in.
 *
 * It is an event machine now. The voice loop runs continuously and pushes
 * events at us; every one of them is legal in every phase. While he is busy or
 * audible, the only thing that stops him by voice is "Hi Jarvis" — see
 * onInterrupt. Typing waits for him to finish rather than cutting him off.
 */

/** How long to wait for someone to start speaking after he wakes. Generous:
 *  people say his name and *then* think about what they wanted. */
const AWAIT_SPEECH_MS = 14000

/** The loading screen is on screen for at least this long, then for as long
 *  as start-up still needs. Nothing waits past both being true. */
const BOOT_MIN_MS = 6000
/** The most the loading screen waits for the backend's first answer — the
 *  same total the old boot sequence allowed (9.2s + 3s). */
const BOOT_BACKEND_CEILING_MS = 12200

/** crypto.randomUUID needs a secure context, which a LAN address over plain
 *  http is not. Not worth failing a whole turn over an id. */
const newId = () =>
  globalThis.crypto?.randomUUID?.() ??
  `id${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`

/** The same mishearings voice.ts accepts for the wake word — otherwise a turn
 *  that woke him as "travis" gets that word sent on to the model as a question. */
const NAME = '(?:jarvis|jarvys|jervis|travis|jarviss|java\'s|jarv)'
/** "Hi job is": "Hi Jarvis" as the on-device recogniser hears it (turn.ts), only after the greeting. */
const GREETED_MISHEARING = '(?:hey|hi)[\\s,.!-]*job[\\s-]?is'
/** A bare vocative — "Jarvis", "hey jarvis" — with nothing asked. */
const BARE_NAME = new RegExp(`^(?:(?:hey|hi|ok|okay|yo)?\\s*${NAME}|${GREETED_MISHEARING})[\\s,.!?]*$`, 'i')
/** A leading vocative on a real command: "Jarvis, what's the weather". */
const LEADING_NAME = new RegExp(`^(?:(?:hey|hi|ok|okay|yo)?\\s*${NAME}|${GREETED_MISHEARING})\\b[\\s,.:!?-]*`, 'i')

/** The same words twice inside this window is one utterance delivered twice. */
const DUPLICATE_MS = 2500

/** Which answer-detail setting the model has been told, per conversation. */
const detailTold = makeDetailTracker()
/** What is on screen, told to JARVIS when it changes (screen.ts: places and result kinds, never customer details). */
const screenTold = makeScreenTracker()

export default function App() {
  const store = useStore
  const phase = useStore((s) => s.phase)
  const history = useRef<Msg[]>([])
  const speaker = useRef<ReturnType<typeof createSpeaker> | null>(null)
  const voice = useRef<Voice | null>(null)

  /**
   * Monotonic turn counter. Every await in a turn checks it on the way out:
   * if it has moved, that turn was superseded by a barge-in and must not touch
   * the phase, the speaker, or the busy state on its way to the floor.
   */
  const turn = useRef(0)
  /** The JARVIS turn id the answer in flight will appear under, so pictures
   *  that arrive before its first word still land beside it. */
  const answerId = useRef<string | null>(null)
  const booting = useRef(false)
  /**
   * Set from the moment Always Ready's "Hey Jarvis" opens (or finds) the window
   * starting up, until the start-up hands over. People carry straight on after
   * the wake phrase; while this is set, what they say during start-up is the
   * command, not noise to be ignored (see mode()).
   */
  const wokeFromTray = useRef(false)
  /** A command finished during start-up, answered the moment it ends. */
  const heardWhileBooting = useRef('')
  /** Start of a command finished during start-up while the user was still
   *  talking at the hand-over: sent together with the rest of it. */
  const bootPrefix = useRef('')
  const bootPrefixTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const clearBootPrefix = () => {
    bootPrefix.current = ''
    if (bootPrefixTimer.current) clearTimeout(bootPrefixTimer.current)
    bootPrefixTimer.current = null
  }
  const idleTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** The window the current listen was opened with, so hearing the user can
   *  restart it rather than letting it run out mid-question. */
  const idleWindow = useRef(AWAIT_SPEECH_MS)
  /** Typed while he was talking; sent the moment he finishes. */
  const queued = useRef('')
  /** The last utterance handed to respond(), for refusing a repeat of it. */
  const lastSent = useRef({ text: '', at: 0 })
  /**
   * Things the interface did without the model, told to it with the next
   * question. On the bridge the conversation lives in the agent session, so a
   * site opened locally would otherwise be news to it — and "now search it for
   * brake pads" would have nothing for "it" to mean.
   */
  const asides = useRef<string[]>([])
  /** Whether the turn about to run was typed or spoken, for the garage activity log. */
  const inputSource = useRef<'chat' | 'voice'>('voice')
  /**
   * Moves whenever Voice Mode or Voice Response changes. A turn only speaks
   * while it still matches the value it started with, so switching mid-answer
   * never resumes the old answer's audio from the middle — on either path.
   */
  const audioEpoch = useRef(0)
  /** Moves whenever the voice loop is started or stopped, so a start that
   *  finishes after Voice Mode was turned off is thrown away. */
  const voiceGen = useRef(0)

  // -- helpers --------------------------------------------------------------

  const clearIdle = () => {
    if (idleTimer.current) clearTimeout(idleTimer.current)
    idleTimer.current = null
  }

  /** The window is hidden in the tray (jarvis:window-visible). */
  const inTray = useRef(false)
  const [trayGeneration, setTrayGeneration] = useState(0)
  /** The command window open now, for the voice loop's one-utterance and follow-up rules. */
  const listenWindow = useRef<{ kind: 'await' | 'follow-up'; id: number }>({ kind: 'await', id: 0 })
  /** The tray wake listener stands in for the page while it is dormant (lib/voiceStandby.ts). */
  const trayStandby = useRef(false)
  /** The voice loop is being started: not to be started again. */
  const startingVoice = useRef(false)
  const releaseTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const retryTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const handoverRetries = useRef(0)
  const handover = useRef<{ started: number; confirmed: boolean; timer: ReturnType<typeof setTimeout> } | null>(null)
  const handoverFailed = useRef(false)
  const stopClap = useRef<(() => void) | null>(null)
  const backFromTrayAt = useRef(0)

  const silence = () => {
    speaker.current?.cancel()
    speaker.current = null
  }

  // -- the assistant HUD ------------------------------------------------------

  /**
   * The current task stopped short: cut off, stood down, or abandoned. Told to
   * the HUD so it stops showing work that is no longer happening.
   */
  const cancelTask = () => {
    const a = useAssistant.getState()
    const t = a.lifecycle.task
    if (t) a.emit({ type: 'cancelled', requestId: t.requestId, at: Date.now() })
  }

  /**
   * "Walk me through it". Each stop is spoken on its own speaker, held in
   * speaker.current like any answer, so "Hi Jarvis", Space and Escape cut it
   * off exactly as they cut off an answer, and the reactor follows its level.
   */
  const walkerRef = useRef<Walker | null>(null)
  // Made once, on the first render; its callbacks only read refs and stores.
  if (!walkerRef.current) walkerRef.current = createWalker({
      speak: (text) => {
        const spk = createSpeaker()
        speaker.current = spk
        clearIdle()
        store.getState().setPhase('speaking')
        spk.push(text)
        return { done: spk.end(), cancel: () => spk.cancel() }
      },
      voice: () => voiceOutputOn() && !inTray.current,
      onChange: (w) => useAssistant.getState().setWalk(w),
      onEnd: () => afterSpeech(),
      onRelease: () => afterSpeech(),
    })
  const walker = walkerRef as { current: Walker }
  /** A walk-through is open (playing or paused). */
  const walking = () => {
    const w = walker.current.state()
    return !!w && w.status !== 'done'
  }

  const goDormant = () => {
    // Half a command from start-up belongs to that conversation only.
    clearBootPrefix()
    clearIdle()
    walker.current.interrupted()
    researchWalker.current.interrupted()
    silence()
    if (isBusy(store.getState().phase)) cancelTask()
    turn.current++
    const s = store.getState()
    // A message waiting for him to finish speaking is still the user's.
    if (queued.current) {
      s.setDraft(s.draft ? `${queued.current} ${s.draft}` : queued.current)
      queued.current = ''
    }
    s.setCaption('')
    s.setActiveTool(null)
    music.working(false)
    music.duck(false)
    sfx.duck(false)
    s.setPhase('dormant')
  }

  /**
   * Give up on the user only when they are genuinely silent. The timer used to
   * run from the moment he started listening and nothing reset it while the
   * user spoke, so a long question that began late in the window was cut off
   * by standby half way through. And never while words are held: in
   * push-to-talk those are waiting on the Finish button, not on the clock.
   */
  const armIdle = () => {
    clearIdle()
    idleTimer.current = setTimeout(() => {
      idleTimer.current = null
      if (voice.current?.held()) armIdle()
      else goDormant()
    }, idleWindow.current)
  }

  /** Open the mic and wait. `window` is how long before he gives up. */
  const listen = (window: number) => {
    const s = store.getState()
    s.setCaption('')
    // Voice Mode off: there is no microphone to wait on. Back to standby,
    // ready for the next typed question.
    if (!s.voiceMode) {
      clearIdle()
      s.setPhase('dormant')
      return
    }
    s.setPhase('listening')
    sfx.play('listen')
    listenWindow.current = { kind: window === AWAIT_SPEECH_MS ? 'await' : 'follow-up', id: listenWindow.current.id + 1 }
    idleWindow.current = window
    armIdle()
  }

  /**
   * After an answer: stay open for a follow-up for as long as the setting says,
   * or, with it Off, go to standby and wait for "Hey JARVIS", Space or the button.
   */
  const afterAnswer = () => {
    const ms = store.getState().followUpMs
    if (ms > 0) return listen(ms)
    const s = store.getState()
    clearIdle()
    s.setCaption('')
    s.setPhase('dormant')
  }

  /**
   * He has finished speaking something that was not a model answer (a display
   * command's line, a walk-through): the same as the end of an answer — a
   * question typed while he spoke goes now, otherwise he listens.
   */
  const afterSpeech = () => {
    speaker.current = null
    const next = queued.current
    queued.current = ''
    if (next) {
      inputSource.current = 'chat'
      void respond(next)
    } else afterAnswer()
  }

  // -- one turn -------------------------------------------------------------

  /**
   * A plain "open eBay" or "search eBay for brake pads", done here. The link
   * comes from the same validated table the model's open_website uses; only
   * the round trip through Claude is skipped. Returns what he said.
   */
  const answerLocally = (link: WebLink, turnId: string, spk: ReturnType<typeof createSpeaker>) => {
    const s = store.getState()
    const opened = openInNewTab(link.url)
    const line = addresser.opening(spokenOpen(link, opened))
    s.ensureTurn(turnId)
    s.addWebNote(turnId, { kind: 'link', label: link.label, url: link.url, opened })
    s.setPhase('speaking')
    s.appendToLastTurn(line)
    spk.push(line)
    if (usingBridge) asides.current.push(`(Context: the interface itself just did this for the user: ${describeOpen(link, opened)})`)
    return line
  }

  /**
   * A garage records command recognised on this computer (lib/garage/commands):
   * previewed against the workbook, shown in Garage Records, and answered in a
   * line. Nothing about it goes to the model — not the name, not the number.
   * The model is only told, on the next turn, that the interface handled one.
   */
  const answerGarage = async (cmd: GarageCommand, turnId: string, spk: ReturnType<typeof createSpeaker>) => {
    const s = store.getState()
    let line: string
    try {
      // Every word he says is generated on this machine, so a registration can be spelled back.
      line = await runCommand(cmd, inputSource.current, pickReceiptFile, { readBack: true })
    } catch (err) {
      console.error('[garage] command failed:', (err as Error)?.name ?? 'error')
      line = 'Garage Records couldn’t do that. The reason is on screen.'
    }
    // What is shown and what is said are the same line, addressed the same way.
    line = addresser.opening(line)
    s.ensureTurn(turnId)
    s.setPhase('speaking')
    s.appendToLastTurn(line)
    spk.push(line)
    if (usingBridge) asides.current.push('(Context: the interface itself just handled a garage records request on screen; its details stay on screen.)')
    return line
  }

  /**
   * "Read the full explanation aloud": the previous answer, all of it, spoken.
   * Nothing goes to the model — the words are already on screen. With Voice
   * Response off it says so on screen rather than overriding the switch.
   */
  const readBack = (turnId: string, spk: ReturnType<typeof createSpeaker>) => {
    const s = store.getState()
    const prev = [...s.turns].reverse().find((t) => t.role === 'jarvis' && t.text && t.id !== turnId)
    // Addressed before it is shown, so the screen and the voice say the same.
    const line = addresser.opening(
      !prev
        ? 'There’s no answer to read yet.'
        : !s.voiceResponse
          ? 'Voice Response is off. The full answer is on screen.'
          : 'Here it is in full.',
    )
    s.ensureTurn(turnId)
    s.setPhase('speaking')
    s.appendToLastTurn(line)
    spk.push(line)
    if (prev && s.voiceResponse) spk.push(` ${speakable(prev.text)}`)
    return line
  }

  /** The result on the stage, else the newest one. */
  const resultInView = (): Result | null => {
    const a = useAssistant.getState()
    return a.results.find((r) => r.id === a.currentId) ?? a.results[0] ?? null
  }

  /** Start a walk-through of a result. Returns what to say when there is nothing to walk. */
  const startWalk = (r: Result | null): string => {
    if (!r) return 'There’s nothing on screen to walk through.'
    useAssistant.getState().present(r.id)
    if (!walker.current.start(r)) return 'There’s nothing in it to walk through.'
    return ''
  }

  /**
   * "Go to sleep": stand down, let the core settle, then close to the tray —
   * the window's own close, so Always Ready and the tray behave exactly as for
   * the X button. In the browser there is no tray; he only stands down.
   */
  const goToSleep = () => {
    walker.current.dismiss()
    goDormant()
    const a = useAssistant.getState()
    const close = desktop()?.closeToTray
    if (!close) return
    a.setSleeping(true)
    const reduced = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)').matches
    setTimeout(() => {
      void close().then((ok) => {
        if (!ok) useAssistant.getState().setSleeping(false)
      })
    }, reduced ? 0 : 600)
  }

  /**
   * A request about what is on screen (lib/assistant/displayCommands), done
   * here against the results themselves. Nothing goes to the model; on the
   * bridge it is told afterwards, the way a locally opened site is.
   */
  const answerDisplay = (cmd: DisplayCommand, said: string, requestId: string) => {
    const s = store.getState()
    const a = useAssistant.getState()
    const current = a.results.find((r) => r.id === a.currentId) ?? null
    let line = ''
    let shown: Result | null = null
    let listenAfter = true
    // What was true before the change, so what he says is about what changed.
    const fromArea = useNav.getState().area
    const before = { area: fromArea, view: fromArea === 'automotive' ? currentView() : null }
    const hidden = inTray.current
    const was = (r: Result) => ({ hidden, onStage: !hidden && deckShown(fromArea) && r.id === current?.id })
    // What was said goes in the conversation before anything it starts.
    s.pushTurn({ id: newId(), role: 'user', text: said })

    // Results are presented on Home or in Automotive; a full page (Library,
    // Settings) makes way for them.
    const toStage = () => {
      if (!deckShown(useNav.getState().area)) useNav.getState().go('home')
    }

    switch (cmd.kind) {
      case 'navigate': {
        useNav.getState().go(cmd.area, cmd.view)
        // Said from where the app now is, not from what was asked for.
        const area = useNav.getState().area
        line = placeLine(before, { area, view: area === 'automotive' ? currentView() : null })
        break
      }
      case 'show': {
        // Out of the tray or a minimised window first.
        desktop()?.alwaysReady?.pageWake?.()
        toStage()
        const r = current ?? a.results[0] ?? null
        if (r) {
          line = showLine(r, was(r))
          a.present(r.id)
          shown = r
        } else line = 'There’s nothing to show yet.'
        break
      }
      case 'open': {
        desktop()?.alwaysReady?.pageWake?.()
        toStage()
        const r =
          cmd.which === 'last'
            ? findLast(a.results, cmd.target)
            : search(a.results.filter((x) => matchesTarget(x, cmd.target)), cmd.query)[0] ?? null
        if (r) {
          line = showLine(r, was(r))
          a.present(r.id)
          shown = r
        } else {
          const what = cmd.target === 'result' ? 'result' : cmd.target
          line = cmd.which === 'last' ? `I don’t have a ${what} to open yet.` : `I can’t find a ${what} matching that.`
        }
        break
      }
      case 'maximise': {
        toStage()
        if (!current) {
          line = 'There’s nothing on screen to enlarge.'
          break
        }
        const pick =
          (cmd.target === 'chart' && current.blocks.find((b) => b.kind === 'chart')) ||
          (cmd.target === 'diagnosis' && current.blocks.find((b) => b.kind === 'diagnosis')) ||
          (cmd.target === 'report' && current.blocks.find((b) => b.kind === 'report' || b.kind === 'diagnosis')) ||
          current.blocks.find((b) => b.kind !== 'answer' && b.kind !== 'sources') ||
          current.blocks[0]
        if (cmd.target === 'chart' && pick?.kind !== 'chart') line = 'This result doesn’t have a chart.'
        else if (pick) a.maximise(pick.id)
        break
      }
      case 'restore':
        a.maximise(null)
        break
      case 'back':
        if (!a.back()) line = 'There’s nothing to go back to.'
        break
      case 'walkthrough':
        toStage()
        line = startWalk(current ?? resultInView())
        listenAfter = !!line
        break
      case 'walk':
        // The walker hands the conversation back itself when it stops
        // talking (onEnd, onRelease); while it talks, it holds it.
        listenAfter = false
        if (cmd.step === 'next') walker.current.next()
        else if (cmd.step === 'previous') walker.current.previous()
        else if (cmd.step === 'resume') walker.current.resume()
        else if (cmd.step === 'stop') walker.current.stop()
        else if (cmd.step === 'done') {
          // The mechanic says the step being read is done: tick it, read the next.
          const w = walker.current.state()
          const step = w?.steps[w.index]
          if (step && step.item !== null) useAssistant.getState().tick(step.blockId, step.item, true)
          walker.current.next()
        } else walker.current.pause()
        break
      case 'sources': {
        const has = current?.blocks.some((b) => b.kind === 'sources')
        if (cmd.show && !has) line = 'This result doesn’t list any sources.'
        else a.setSources(cmd.show)
        break
      }
      case 'show_all':
        toStage()
        a.setShowAll(true)
        break
      case 'close':
        a.close()
        break
      case 'history':
        useNav.getState().go('library')
        break
      case 'sleep':
        a.emit({ type: 'result_ready', requestId, resultId: '', at: Date.now() })
        goToSleep()
        return
    }

    a.emit({ type: 'result_ready', requestId, resultId: shown?.id ?? current?.id ?? '', at: Date.now() })
    if (shown) a.emit({ type: 'presentation_started', requestId, resultId: shown.id, at: Date.now() })
    if (shown && usingBridge) {
      asides.current.push(`(Context: the interface itself just put the earlier result "${shown.title}" back on screen.)`)
    }

    if (line) {
      line = addresser.opening(line)
      const id = newId()
      s.ensureTurn(id)
      s.appendToLastTurn(line)
      // The listening window must not run out while he is answering.
      clearIdle()
      const spk = createSpeaker()
      speaker.current = spk
      s.setPhase('speaking')
      spk.push(line)
      const mine = turn.current
      void spk.end().then(() => {
        if (mine !== turn.current || speaker.current !== spk) return
        if (listenAfter) afterSpeech()
        else speaker.current = null
      })
      return
    }
    if (listenAfter) afterSpeech()
  }

  // -- research ---------------------------------------------------------------

  /**
   * Research (lib/research, bridge/research): started only by an explicit
   * request, run by the bridge, shown on a card and, once the owner agrees, in
   * a workspace. Lines are spoken through the same public speaker as any other
   * local answer; nothing here touches the microphone or the voice engine.
   */
  const researchWalkerRef = useRef<Walker | null>(null)
  if (!researchWalkerRef.current) researchWalkerRef.current = createWalker({
      speak: (text) => {
        const spk = createSpeaker()
        speaker.current = spk
        clearIdle()
        store.getState().setPhase('speaking')
        spk.push(text)
        return { done: spk.end(), cancel: () => spk.cancel() }
      },
      voice: () => voiceOutputOn() && !inTray.current,
      // The narrated panel is the highlighted one; when the walk is over nothing stays lit.
      onChange: (w) => {
        const d = useResearch.getState().dispatch
        d({ t: 'walk', on: !!w && w.status !== 'done' })
        d({ t: 'active', id: w && w.status !== 'done' ? (w.steps[w.index]?.blockId ?? null) : null })
      },
      onEnd: () => afterSpeech(),
      onRelease: () => afterSpeech(),
    })
  const researchWalker = researchWalkerRef as { current: Walker }

  /** Say a line about research: shown in the conversation, spoken when the window is up and nothing else is being said. */
  const sayResearch = (text: string) => queueResearchSpeech(useResearch.getState(), {
    current: () => useResearch.getState(),
    hidden: () => inTray.current,
    busy: () => isBusy(store.getState().phase),
    schedule: (fn) => { setTimeout(fn, 1500) },
    speak: () => {
    const line = addresser.opening(text)
    const s = store.getState()
    s.ensureTurn(newId())
    s.appendToLastTurn(line)
    clearIdle()
    const spk = createSpeaker()
    speaker.current = spk
    s.setPhase('speaking')
    spk.push(line)
    const mine = turn.current
    void spk.end().then(() => {
      if (mine !== turn.current || speaker.current !== spk) return
      afterSpeech()
    })
    },
  })

  /**
   * The ready line while the window stays hidden: spoken through the public
   * speaker with voice output lifted only for this line, and the window,
   * the microphone and the conversation phase left exactly as they were. With
   * Voice Response off it stays silent; the card has it on the next open.
   */
  const sayInTray = (text: string) => {
    const s = store.getState()
    if (!voiceAllowed({ voiceMode: s.voiceMode, voiceResponse: s.voiceResponse }).speak) return
    const line = addresser.opening(text)
    s.ensureTurn(newId())
    s.appendToLastTurn(line)
    setVoiceOutput(true)
    const spk = createSpeaker()
    spk.push(line)
    void spk.end().finally(() => {
      if (inTray.current) setVoiceOutput(false)
    })
  }

  const researchCtx = () => {
    const r = useResearch.getState()
    return { flow: r.flow, workspaceOpen: r.workspaceOpen, hasFailedSection: failedSections(r).length > 0, hasReport: !!r.report }
  }

  /** A short research answer goes on the ordinary stage as a session-only result. */
  const compactResearch = (report: ResearchReport) => {
    if (!deckShown(useNav.getState().area)) useNav.getState().go('home')
    useAssistant.getState().putResult(compactResult(report, newRequestId()), { present: true })
    sayResearch(compactLine(report))
  }

  const startResearch = async (topic: string) => {
    const r = useResearch.getState()
    if (r.flow === 'starting' || r.flow === 'researching') {
      sayResearch(failureLine('busy'))
      return
    }
    // A report left unpresented makes way for the new one.
    if (r.jobId && r.flow !== 'idle') void researchClient.dismiss(r.jobId)
    await researchRuntime.start(topic)
  }

  /** Walk panel to panel without speaking (Next and Previous before, or without, a narrated walk). */
  const stepPanel = (delta: number) => {
    const r = useResearch.getState()
    if (!r.report) return
    const ids = researchWalkSteps(r.report).map((x) => x.blockId)
    if (!ids.length) return
    const at = r.activePanel ? ids.indexOf(r.activePanel) : -1
    r.dispatch({ t: 'active', id: ids[Math.min(ids.length - 1, Math.max(0, at + delta))] })
  }

  /** Every research control, voice or button. */
  const runResearch = (cmd: ResearchCommand) => {
    const r = useResearch.getState()
    const d = r.dispatch
    switch (cmd.kind) {
      case 'present':
        if (!r.report) return
        walker.current.dismiss()
        presentReport(r.report, {
          wake: () => desktop()?.alwaysReady?.pageWake?.(),
          showCompact: compactResearch,
          dismissJob: () => { if (r.jobId) void researchClient.dismiss(r.jobId) },
          finishCompact: () => d({ t: 'finish_compact' }),
          openWorkspace: () => d({ t: 'present' }),
          sayPresent: () => sayResearch(presentLine()),
        })
        return
      case 'decline':
        declineReport(d)
        return
      case 'close':
        researchWalker.current.dismiss()
        d({ t: 'close' })
        return
      case 'closeToTray':
        researchWalker.current.dismiss()
        d({ t: 'close' })
        void desktop()?.closeToTray?.()
        return
      case 'walk': {
        if (!r.report) return
        walker.current.dismiss()
        const steps = researchWalkSteps(r.report)
        if (!researchWalker.current.startSteps(r.report.jobId, steps)) sayResearch('There’s nothing in it to walk through.')
        return
      }
      case 'next':
        if (researchWalker.current.state()) researchWalker.current.next()
        else stepPanel(1)
        return
      case 'previous':
        if (researchWalker.current.state()) researchWalker.current.previous()
        else stepPanel(-1)
        return
      case 'sources':
        d({ t: 'sources', on: cmd.on, focus: cmd.focus })
        return
      case 'openSource': {
        const url = safeHttpUrl(r.report?.sources.find((x) => x.id === cmd.sourceId)?.url)
        if (url) void desktop()?.openExternal(url)
        return
      }
      case 'pin':
        d({ t: 'pin', on: cmd.on })
        return
      case 'expand':
        d({ t: 'expand', on: cmd.on })
        return
      case 'cancel':
        if (r.flow !== 'starting' && r.flow !== 'researching') return
        researchRuntime.cancel()
        sayResearch(cancelledLine())
        return
      case 'dismiss':
        researchWalker.current.dismiss()
        if (r.jobId) void researchClient.dismiss(r.jobId)
        d({ t: 'dismiss' })
        return
      case 'retry':
        if (!r.jobId || r.retrying) return
        d({ t: 'retry', sectionId: cmd.sectionId })
        void researchClient.retry(r.jobId, cmd.sectionId)
        return
      case 'again':
        if (r.topic) {
          if (r.jobId) void researchClient.dismiss(r.jobId)
          d({ t: 'dismiss' })
          void startResearch(r.topic)
        }
        return
    }
  }

  /** A spoken or typed research request. Returns nothing: the card and the speaker say the rest. */
  const answerResearch = (intent: ResearchIntent, said: string, requestId: string) => {
    const s = store.getState()
    const a = useAssistant.getState()
    s.pushTurn({ id: newId(), role: 'user', text: said })
    a.emit({ type: 'result_ready', requestId, resultId: '', at: Date.now() })
    // A new question ends any walk-through of an ordinary result.
    if (intent.kind === 'start' || intent.kind === 'walk') walker.current.dismiss()
    switch (intent.kind) {
      case 'start':
        void startResearch(intent.topic)
        return
      case 'present':
      case 'decline':
      case 'cancel':
        runResearch({ kind: intent.kind })
        return
      case 'walk':
        // The walker hands the conversation back itself when it stops talking.
        runResearch({ kind: 'walk' })
        return
      case 'next':
      case 'previous': {
        const holding = !!researchWalker.current.state()
        runResearch({ kind: intent.kind })
        if (!holding) afterSpeech()
        return
      }
      case 'sources':
      case 'hide_sources':
        runResearch({ kind: 'sources', on: intent.kind === 'sources' })
        break
      case 'expand':
        runResearch({ kind: 'expand', on: true })
        break
      case 'close':
        runResearch({ kind: 'close' })
        break
      case 'retry': {
        const first = failedSections(useResearch.getState())[0]
        if (first) runResearch({ kind: 'retry', sectionId: first })
        break
      }
    }
    afterSpeech()
  }
  /** A globe request (lib/gev): done here with no model, and said from what actually happened. */
  const answerGev = async (intent: GevIntent, said: string, requestId: string) => {
    const s = store.getState()
    const a = useAssistant.getState()
    s.pushTurn({ id: newId(), role: 'user', text: said })
    a.emit({ type: 'result_ready', requestId, resultId: '', at: Date.now() })
    walker.current.dismiss()
    if (showsGlobe(intent) && useNav.getState().area !== 'globe') useNav.getState().go('globe')
    const mine = turn.current
    const myAudio = audioEpoch.current
    s.setPhase('thinking')
    const g = useGev.getState()
    const run = await runGev(intent, guardGevApi(gevClient, () => mine === turn.current), undefined, { cameras: g.cameras, selectedId: g.selection?.id ?? '' })
    // Results can contain requested locations or selected entities; keep them out of logs.
    if (mine !== turn.current) return
    if (run.area === 'home' && useNav.getState().area === 'globe') useNav.getState().go('home')
    const line = addresser.opening(run.line)
    s.ensureTurn(newId())
    s.appendToLastTurn(line)
    clearIdle()
    if (myAudio !== audioEpoch.current) { afterSpeech(); return }
    const spk = createSpeaker()
    speaker.current = spk
    s.setPhase('speaking')
    spk.push(line)
    void spk.end().then(() => {
      if (mine === turn.current && speaker.current === spk) afterSpeech()
    })
  }
  const researchLatest = useRef({ say: sayResearch, sayHidden: sayInTray, compact: compactResearch, run: runResearch })
  researchLatest.current = { say: sayResearch, sayHidden: sayInTray, compact: compactResearch, run: runResearch }

  const respond = async (said: string): Promise<void> => {
    const mine = ++turn.current
    // A reply is owed: the addresser counts it, and notices a return after a long break.
    addresser.beginTurn()
    const stale = () => mine !== turn.current
    const myAudio = audioEpoch.current
    /** Voice settings unchanged since this turn began: it may still speak. */
    const voiceLive = () => myAudio === audioEpoch.current

    // Every request gets an id, in order; the HUD drops anything from an older one.
    const requestId = newRequestId()
    {
      const at = Date.now()
      const a = useAssistant.getState()
      a.emit({ type: 'request_received', requestId, input: inputSource.current, text: said, at })
      if (inputSource.current === 'voice') a.emit({ type: 'transcript_final', requestId, text: said, at })
    }

    // Garage records commands are handled here, on this computer: customer
    // details in them never reach the model. "Confirm" only means something
    // while a preview is waiting for it.
    const garageCmd = matchGarageCommand(said, { pending: !!useGarage.getState().pending })
    // "Research …", and the answers to what research asks: handled here, with
    // no model. Each only applies in the state it belongs to (lib/research/intent).
    const researchIntent = garageCmd ? null : matchResearchIntent(said, researchCtx())
    if (researchIntent) {
      answerResearch(researchIntent, said, requestId)
      return
    }
    // "Show Tokyo on the globe": only where the desktop shell offers the globe (JARVIS_GEV=1).
    const g0 = useGev.getState()
    const gev = garageCmd ? null : gevRoute(g0.enabled === true, said, { area: useNav.getState().area, choices: openChoices().map((c) => c.country), cameras: g0.cameras.length })
    if (gev) {
      void answerGev(gev, said, requestId)
      return
    }
    // "Show it", "maximise the chart", "walk me through it": about what is on
    // screen, done here. Garage confirmations come first: "cancel" during a
    // walk-through still cancels a waiting record change.
    const display = garageCmd ? null : matchDisplayCommand(said, { walking: walking() })
    if (display) {
      answerDisplay(display, said, requestId)
      return
    }
    // A new question ends any walk-through, keeping nothing half-spoken.
    walker.current.dismiss()
    // Asked from the Library or Settings: the answer is presented on Home
    // (or Automotive, which a Garage Records command brings forward itself).
    // A spoken question asked while the globe is up is answered aloud and the globe stays: room speech that
    // reaches the model must not throw the globe away. Typed questions still go to Home, where the answer is shown.
    const onGlobe = useNav.getState().area === 'globe' && inputSource.current === 'voice'
    if (!deckShown(useNav.getState().area) && !onGlobe) useNav.getState().go('home')
    // Only an utterance that is wholly an open or search command, nothing more.
    const command = garageCmd ? null : matchOpenCommand(said)
    const local = command ? buildLink(command) : null
    // "More detail" and "read it all out" are about the previous answer, so
    // the mechanic never has to repeat the question.
    const request = local || garageCmd ? null : detailRequest(said)
    const trace = beginTrace(said, local || garageCmd || request === 'read-full' ? 'local' : 'model')

    clearIdle()
    const s = store.getState()
    // Last turn's panels and blades go now, before the new answer starts
    // putting its own up. Anything the model marked sticky survives.
    s.clearPanels()
    s.clearBlades()
    s.setCaption('')
    s.pushTurn({ id: newId(), role: 'user', text: said })
    s.setPhase('thinking')

    const spk = createSpeaker({
      onSound: (kind) => {
        mark(trace, 'firstAudio')
        if (kind === 'answer') mark(trace, 'answerAudio')
      },
      // Where the owner's name goes, if this reply should carry it.
      opening: addresser.opening,
      // "Read it all out" means all of it, lists included.
      fullLists: request === 'read-full',
    })
    speaker.current = spk
    sfx.duck(true)
    music.duck(true)

    const turnId = newId()
    answerId.current = turnId
    let started = false
    /**
     * What he says while the work is under way: one acknowledgement when real
     * work is known to be running, at most one honest update, nothing once
     * the answer begins (lib/assistant/acks).
     */
    const acks = createAcks((line, kind) => {
      if (stale() || !voiceLive()) return
      const said = kind === 'ack' ? addresser.line(line, 'ack') : line
      spk.say(said)
      if (kind === 'ack') useAssistant.getState().emit({ type: 'acknowledged', requestId, line: said, at: Date.now() })
    })
    const slowAck = setTimeout(() => acks.slow(working()), SLOW_ACK_MS)
    /** ask() has returned and the turn has been wound up here. */
    let handedBack = false
    /** Speech that arrived after that — see onSettled below. */
    let late: ReturnType<typeof createSpeaker> | null = null
    /** The diagnostic case this question was asked about, if one is open. */
    let scan: { caseId: string | null; text: string } | null = null
    /** Only the spoken summary goes to the speaker; the written part is shown. */
    const spoken = makeSpokenFilter()
    let detailSent = false
    /** Where this exchange was saved on its case, so a late tail can be added. */
    let recorded: { caseId: string; at: number } | null = null

    /**
     * The answer as result blocks, rebuilt from the text on screen — the same
     * text that is spoken — at most once a frame while it streams, and once
     * more when it is complete. Charts come only from the open case's own
     * recording, and only for channels the answer names.
     */
    const resultId = newResultId()
    const resultAt = Date.now()
    const planBefore = useGarage.getState().pending?.plan.planId ?? null
    let liveFrame = 0
    /** A site opened locally is worth showing, not keeping. */
    let sessionOnly = false
    const buildFromTurn = (final: boolean): Result | null => {
      const shown = store.getState().turns.find((t) => t.id === turnId)?.text ?? ''
      if (!shown.trim()) return null
      const recordings = final ? activeCase(useScan.getState())?.report.recordings : undefined
      const r = { ...buildResult(shown, { requestId, final, id: resultId, createdAt: resultAt, recordings, turnId }), sessionOnly }
      return useAssistant.getState().putResult(r, { present: true }) ? r : null
    }
    const liveResult = () => {
      if (liveFrame) return
      liveFrame = requestAnimationFrame(() => {
        liveFrame = 0
        // Cut off or superseded since this frame was asked for: nothing to show.
        if (stale()) return
        buildFromTurn(false)
      })
    }
    const finishResult = (keepForSessionOnly = sessionOnly) => {
      sessionOnly = keepForSessionOnly
      if (liveFrame) cancelAnimationFrame(liveFrame)
      liveFrame = 0
      const r = buildFromTurn(true)
      if (!r) return
      const a = useAssistant.getState()
      const at = Date.now()
      a.emit({ type: 'result_ready', requestId, resultId: r.id, at })
      a.emit({ type: 'presentation_started', requestId, resultId: r.id, at })
    }

    /**
     * Garage Records on the HUD. A new preview is shown with Confirm, Correct
     * and Cancel and nothing is called saved; "confirm" or "cancel" said to a
     * preview already waiting shows that preview again with what the workbook
     * reported — the only source of "saved". Anything else (a search, a
     * refusal) is the line he said, kept for this session only.
     */
    const presentGarage = (kind: GarageCommand['kind'] | null, line: string) => {
      const g = useGarage.getState()
      const a = useAssistant.getState()
      const at = Date.now()
      if (g.pending && g.pending.plan.planId !== planBefore) {
        const r = { ...garageResult(requestId, g.pending.plan, g.pending.action, line), turnId }
        if (!a.putResult(r, { present: true })) return
        a.emit({ type: 'confirmation_required', requestId, resultId: r.id, operation: g.pending.plan.title, at })
        a.emit({ type: 'presentation_started', requestId, resultId: r.id, at })
        return
      }
      if (kind === null) return
      const prior = planBefore
        ? a.results.find((r) => r.blocks.some((b) => b.kind === 'garage' && b.planId === planBefore))
        : undefined
      if (prior && (kind === 'confirm' || kind === 'cancel')) {
        a.present(prior.id)
        a.emit({ type: 'confirmation_required', requestId, resultId: prior.id, operation: prior.title, at })
        const st = useAssistant.getState().garage[planBefore!]
        if (st?.state === 'saved') a.emit({ type: 'action_succeeded', requestId, operation: prior.title, at })
        else if (st?.state === 'failed') a.emit({ type: 'action_failed', requestId, reason: st.message, at })
        else if (st?.state === 'cancelled' || st?.state === 'superseded') a.emit({ type: 'cancelled', requestId, at })
        return
      }
      finishResult(true)
    }

    try {
      let text: string
      /** The bridge is still putting this answer's pictures up. */
      let presenting = false
      if (garageCmd) {
        mark(trace, 'sent')
        text = await answerGarage(garageCmd, turnId, spk)
        mark(trace, 'firstText')
        requestAnimationFrame(() => mark(trace, 'firstShown'))
      } else if (local) {
        mark(trace, 'sent')
        text = answerLocally(local, turnId, spk)
        mark(trace, 'firstText')
        requestAnimationFrame(() => mark(trace, 'firstShown'))
      } else if (request === 'read-full') {
        mark(trace, 'sent')
        text = readBack(turnId, spk)
        mark(trace, 'firstText')
        requestAnimationFrame(() => mark(trace, 'firstShown'))
      } else {
        const notes = asides.current.splice(0)
        // An open diagnostic case travels with the question, redacted, the
        // same way the asides do — see scanStore.takeContext.
        scan = takeContext(!usingBridge)
        if (scan?.text) notes.push(scan.text)
        // Where the user is and what is on the stage, so "this" and "that
        // report" mean what they can see. Only when it has changed.
        const area = useNav.getState().area
        const a = useAssistant.getState()
        // The same rule Presence uses: Library and Settings hide the stage.
        const staged = area !== 'library' && area !== 'settings' && area !== 'globe'
        const showing = staged && a.currentId ? a.results.find((r) => r.id === a.currentId) ?? null : null
        const screen = screenTold.take(screenNote({ area, view: area === 'automotive' ? currentView() : null, result: showing }))
        if (screen) notes.push(screen)
        // One line saying how much to write; the rules for it are in the
        // system prompt. "More detail" is a one-off Deep Analysis of the last
        // answer rather than a new question.
        const { answerDetail, responseMode } = store.getState()
        const expand = request === 'expand'
        const tag = detailTold.take(answerDetail, !usingBridge, expand ? 'deep' : null)
        if (tag) {
          notes.push(tag)
          detailSent = true
        }
        const asked = expand ? EXPAND_PROMPT : said
        const prompt = notes.length ? `${notes.join('\n')}\n\n${asked}` : asked
        // A deep written answer gets deep reasoning, unless Fast was chosen.
        const mode = responseMode === 'auto' && (expand || answerDetail === 'deep') ? 'deep' : responseMode
        mark(trace, 'sent')
        const handlers: AskHandlers = {
          onTiming: (b) => attachBridge(trace, b),
          onSettled: () => {
            // The answer went on after it was handed back — the written part
            // of a diagnosis often does — so the case gets all of it, not the
            // part that had arrived when it was first saved.
            if (recorded) {
              const shown = store.getState().turns.find((t) => t.id === turnId)?.text
              if (shown) useScan.getState().amendExchange(recorded.caseId, recorded.at, shown)
            }
            // The result gets the whole answer too; a superseded one is only
            // completed where it is kept, never put back on the stage.
            if (handedBack) finishResult()
            if (stale()) return
            const rest = spoken.flush()
            if (rest && !late && handedBack && voiceLive()) {
              late = createSpeaker()
              speaker.current = late
            }
            if (rest && voiceLive()) late?.push(rest)
            const l = late
            if (!l) return
            void l.end().then(() => {
              if (stale() || speaker.current !== l) return
              speaker.current = null
              afterAnswer()
            })
          },
          onText: (delta) => {
            if (handedBack) {
              // The answer was handed back once the panel went up, and then
              // work resumed and produced more of it — often the written part
              // of a diagnosis. It is kept on its own answer even if a newer
              // question has started meanwhile: nothing written is dropped.
              store.getState().appendToTurn(turnId, delta)
              liveResult()
              if (stale()) return
              // Spoken as a continuation, on a speaker "Hi Jarvis" can still
              // cut off. The written part is shown, not spoken: it opens no
              // speaker at all.
              const say = spoken.feed(delta)
              if (!say || !voiceLive()) return
              if (!late) {
                late = createSpeaker()
                speaker.current = late
                clearIdle()
                store.getState().setPhase('speaking')
              }
              late.push(say)
              return
            }
            if (stale()) return
            if (!started) {
              started = true
              acks.answering()
              clearTimeout(slowAck)
              mark(trace, 'firstText')
              // The next frame is the first one that can show it.
              requestAnimationFrame(() => mark(trace, 'firstShown'))
              store.getState().setPhase('speaking')
              // The answer arriving is what ends the tool phase — a timer would
              // clear the readout while a slow tool was still running.
              store.getState().setActiveTool(null)
              music.working(false)
              // A link may already have opened the answer's bubble.
              store.getState().ensureTurn(turnId)
              useAssistant.getState().emit({ type: 'answer_streaming', requestId, at: Date.now() })
            }
            store.getState().appendToLastTurn(delta)
            liveResult()
            const say = spoken.feed(delta)
            if (voiceLive()) spk.push(say)
          },
          onTool: (name) => {
            if (stale()) return
            // Only claim the tooling phase while he has nothing to say yet.
            // Setting it unconditionally pinned the machine in 'tooling' for the
            // rest of any answer that called a tool after it started talking,
            // which also broke the reactor's lip-sync for the remainder.
            if (!started) store.getState().setPhase('tooling')
            store.getState().setActiveTool(name)
            sfx.play('tool')
            music.working(true)
            // An answer that looked in Garage Records may repeat a customer's
            // details: it is shown, never kept after this session.
            if (/garage/i.test(name)) sessionOnly = true
            // The HUD's progress line is this event: a tool really starting.
            {
              const a = useAssistant.getState()
              const first = !a.lifecycle.task?.steps.length
              a.emit({ type: first ? 'task_started' : 'progress_changed', requestId, label: progressLabel(name), source: name, at: Date.now() })
            }
            // Say something the moment work starts — a tool can take ten seconds
            // and silence that long reads as a crash. Once per turn only; a
            // chain of five tools shouldn't produce five apologies.
            acks.tool(forTool(name), progressLabel(name))
          },
        }
        ;({ text, presenting = false } = await ask(prompt, history.current, handlers, mode))
      }
      mark(trace, 'textDone')
      acks.answering()
      clearTimeout(slowAck)
      handedBack = true

      if (stale()) return

      // On the HUD: what this request actually produced.
      if (garageCmd) presentGarage(garageCmd.kind, text)
      else if (request === 'read-full') {
        const a = useAssistant.getState()
        a.emit({ type: 'result_ready', requestId, resultId: a.currentId ?? '', at: Date.now() })
      } else {
        finishResult(!!local)
        // A record change the model proposed during the answer waits on screen for confirmation.
        if (useGarage.getState().pending?.plan.planId !== planBefore) presentGarage(null, text)
      }

      // The case keeps its own record of what was asked about it and what he
      // said, so reopening it later shows the discussion beside the scan.
      if (scan?.caseId && text) {
        const shown = store.getState().turns.find((t) => t.id === turnId)?.text
        recorded = { caseId: scan.caseId, at: useScan.getState().recordExchange(scan.caseId, said, shown || text) }
      }

      // No pictures were asked for: show any components the exchange plainly
      // named. The structured request is the real mechanism; this keeps the
      // direct path, and a model that forgot the tool, from showing nothing.
      // Not while the model's own pictures are still on their way.
      if (text && !presenting && !store.getState().visuals[turnId]) {
        const items = itemsFromText(`${said}\n${text}`, REGISTRY)
        if (items.length) {
          store
            .getState()
            .setVisuals(turnId, resolveRequest({ topic: items[0].component, items }, REGISTRY, newId(), 'text'))
        }
      }

      // The bridge keeps conversation state in its own session, so history is
      // only threaded through on the direct path. A garage command never is:
      // it was handled here precisely so its customer details stay here.
      if (!usingBridge && !garageCmd) {
        history.current.push({ role: 'user', content: said })
        // A local reply may carry the owner's name; the AI is never sent it.
        history.current.push({ role: 'assistant', content: withoutOwnerName(text) || '…' })
        if (history.current.length > 16) {
          history.current = history.current.slice(-16)
        }
      }

      // What was held back at the end of the summary. Anything that streams
      // in after this is a continuation, and is filtered there.
      const rest = spoken.flush()
      if (voiceLive()) spk.push(rest)
      await spk.end()
      mark(trace, 'audioDone')
      if (stale()) return
      sfx.play('done')
    } catch (err) {
      // The scan never reached him; send it again with the next question.
      if (scan?.text) forgetContext(scan.caseId)
      if (detailSent) detailTold.forget()
      screenTold.forget()
      if (stale()) return
      console.error(err)
      sfx.play('error')
      const message = err instanceof Error ? err.message : 'Something went wrong.'
      store.getState().setError(message)
      // Failure on the HUD as failure: what broke, what was heard, nothing made up.
      {
        if (liveFrame) cancelAnimationFrame(liveFrame)
        liveFrame = 0
        const partial = store.getState().turns.find((t) => t.id === turnId)?.text.trim()
        const r = errorResult(requestId, {
          failed: message,
          understood: said,
          known: partial ? ['Part of an answer arrived before it failed. It is in History, and it may be incomplete.'] : [],
          confirm: partial ? ['Anything in the partial answer, before relying on it.'] : [],
        })
        const a = useAssistant.getState()
        a.putResult(r, { present: true })
        a.emit({ type: 'action_failed', requestId, reason: message, at: Date.now() })
      }
    } finally {
      clearTimeout(slowAck)
      if (!stale()) {
        speaker.current = null
        sfx.duck(false)
        music.duck(false)
        store.getState().setActiveTool(null)
        music.working(false)
        // Something was typed while he spoke. It was held back so as not to
        // cut him off; now he has finished, it is the next turn.
        const next = queued.current
        queued.current = ''
        if (next) inputSource.current = 'chat'
        if (next) void respond(next)
        // Stay open. Having to say his name again to add one more sentence is
        // the difference between a conversation and a vending machine. How long
        // is the user's call (the conversation timeout under the composer).
        else afterAnswer()
      }
    }
  }

  // -- voice events ---------------------------------------------------------

  /**
   * What the voice loop should do with what it hears, derived from phase —
   * and from whether he is audible, which the phase alone does not say. The
   * greeting plays while the phase is already 'listening', and the V and T
   * lines while he is on standby; each of those used to be transcribed as the
   * user, so "Yes, sir?" could be sent to the model as a question.
   */
  const mode = (): VoiceMode => {
    const phase = store.getState().phase
    // Starting up because "Hey Jarvis" was heard from the tray: the command
    // is usually spoken now, over the loading screen, so it is listened for.
    // Measured through the real microphone: with this 'deaf', every command
    // said straight after a tray wake was discarded, and only one spoken after
    // the "Yes, sir?" that follows start-up was heard.
    if (phase === 'boot' && wokeFromTray.current && !audible()) return 'command'
    if (phase === 'offline' || phase === 'boot') return 'deaf'
    if (isBusy(phase) || audible()) return 'guard'
    return phase === 'dormant' ? 'wake' : 'command'
  }

  /**
   * @param greet - answer "Yes, sir?" first. Only for a wake that opened the
   *   window from the tray, where the mechanic has waited through start-up
   *   anyway. Otherwise he goes straight to listening, with the wake chime
   *   and the LISTENING indicator: people carry straight on after "Hi
   *   Jarvis", and while he is audible only "Hi Jarvis" is heard, so a
   *   command spoken over the greeting was thrown away. Measured through the
   *   real microphone: "Hi Jarvis" … "add number plate GK53 UJL" arrived as
   *   "Wake sir at number plate gk53 ujl", recorded over "Yes, sir?", and was
   *   ignored as his own voice.
   */
  const onWake = (trailing: string, { greet = false } = {}) => {
    // Voice Mode off: nothing heard reaches a turn, even a transcript that
    // was already on its way when the switch went.
    if (!store.getState().voiceMode) return
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return

    store.getState().setError(null)
    sfx.play('wake')
    // Heard by this page while its window was hidden: bring it forward.
    desktop()?.alwaysReady?.pageWake?.()

    if (!greet) {
      listen(AWAIT_SPEECH_MS)
      return
    }

    // "Jarvis, what's happening in AI this week" in one breath. Waiting for a
    // greeting he didn't need is the most common way an assistant wastes time
    // — but the words after his name are the start of the question, not all
    // of it, so they are not sent from here. Listen quietly; the voice loop is
    // still assembling the sentence and delivers it through onUtterance.
    if (trailing) {
      listen(AWAIT_SPEECH_MS)
      store.getState().setCaption(trailing)
      return
    }

    store.getState().setPhase('waking')

    // Answer to his name. Not awaited: listening starts now, and the voice
    // loop treats the greeting like any other speech — ignored unless it is
    // "Hi Jarvis" — so the question is heard from the moment it ends.
    const greeting = createSpeaker()
    speaker.current = greeting
    greeting.say(attentionReply())
    void greeting.end()

    listen(AWAIT_SPEECH_MS)
  }

  /**
   * Stop him, whatever he was doing, and abandon the answer in flight. Reached
   * only from "Hi Jarvis" and the deliberate controls (Space, the talk button)
   * — never from the microphone merely hearing something.
   */
  const cutIn = () => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return

    const wasBusy =
      phase === 'thinking' || phase === 'tooling' || phase === 'speaking'

    // A walk-through keeps its place: "Hi Jarvis, next" carries on from it.
    const wasWalking = walking() && phase === 'speaking'
    walker.current.interrupted()
    researchWalker.current.interrupted()
    silence()
    if (wasBusy && !wasWalking) cancelTask()
    if (wasBusy) {
      // Abandon the answer in flight. The turn counter moves in respond()'s
      // replacement; bumping it here covers the case where nothing replaces it.
      turn.current++
      interrupt()
      store.getState().setActiveTool(null)
      music.working(false)
      sfx.duck(false)
      music.duck(false)
      idleWindow.current = AWAIT_SPEECH_MS
    }
    // A message typed while he spoke was waiting for him to finish. He has
    // been stopped instead, so it goes back in the box rather than being sent
    // over whatever the user is about to say.
    if (queued.current) {
      const s = store.getState()
      s.setDraft(s.draft ? `${queued.current} ${s.draft}` : queued.current)
      queued.current = ''
    }
    if (phase === 'dormant') return
    store.getState().setPhase('listening')
    armIdle()
  }

  /** "Hi Jarvis" over him: stop, and listen for the next question. */
  const onInterrupt = (trailing: string) => {
    // Voice Mode off: nothing heard reaches a turn, even a transcript that
    // was already on its way when the switch went.
    if (!store.getState().voiceMode) return
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return
    cutIn()
    sfx.play('wake')
    listen(AWAIT_SPEECH_MS)
    // The voice loop is already carrying these into the next turn.
    if (trailing) store.getState().setCaption(trailing)
  }

  /** The user is audibly mid-sentence. Keep the window open. */
  const onHearing = () => {
    // Voice Mode off: nothing heard reaches a turn, even a transcript that
    // was already on its way when the switch went.
    if (!store.getState().voiceMode) return
    const phase = store.getState().phase
    if (phase === 'listening' || phase === 'waking') armIdle()
  }

  // -- typed and push-to-talk input -------------------------------------------

  const isBusy = (phase: string) =>
    phase === 'thinking' || phase === 'tooling' || phase === 'speaking'

  /**
   * A typed message is a turn like any other, with no recogniser involved —
   * except that it does not cut him off. Typed while he is busy, it waits and
   * goes as the next turn when he finishes (see respond's finally).
   */
  const submitText = (text: string) => {
    const said = text.trim()
    const phase = store.getState().phase
    if (!said || phase === 'offline' || phase === 'boot') return
    store.getState().setError(null)
    if (isBusy(phase)) {
      queued.current = queued.current ? `${queued.current}\n${said}` : said
      return
    }
    // Anything half-said is superseded by what was typed.
    voice.current?.cancel()
    inputSource.current = 'chat'
    void respond(said)
  }

  /** Talk button: start listening without the wake word or a greeting. */
  const beginTurn = () => {
    const phase = store.getState().phase
    if (phase === 'offline' || phase === 'boot') return
    if (!store.getState().voiceMode) {
      store.getState().setError('Voice Mode is off. Type your question, or turn Voice Mode on to talk.')
      return
    }
    store.getState().setError(null)
    if (isBusy(phase) || audible()) cutIn()
    else sfx.play('wake')
    listen(AWAIT_SPEECH_MS)
  }

  /** Finish button: send what has been said so far, now. */
  const finishTurn = () => {
    const phase = store.getState().phase
    if (phase === 'listening' || phase === 'waking') voice.current?.finish()
  }

  const onUtterance = (text: string) => {
    // Voice Mode off: nothing heard reaches a turn, even a transcript that
    // was already on its way when the switch went.
    if (!store.getState().voiceMode) return
    const phase = store.getState().phase
    // Said over the loading screen after a tray wake: kept, and answered as
    // soon as start-up hands over (Always Ready, below).
    if (phase === 'boot' && wokeFromTray.current) {
      heardWhileBooting.current = heardWhileBooting.current ? `${heardWhileBooting.current} ${text}` : text
      return
    }
    if (phase === 'offline' || phase === 'boot' || phase === 'dormant') return
    if (bootPrefix.current) {
      text = `${bootPrefix.current} ${text}`
      clearBootPrefix()
    }
    // Never a turn while he is busy or audible. The voice loop already holds
    // to this; a hold timer or a late transcript must not get round it.
    if (isBusy(phase) || audible()) return
    const now = Date.now()
    if (text === lastSent.current.text && now - lastSent.current.at < DUPLICATE_MS) return
    lastSent.current = { text, at: now }

    // People keep using his name as a vocative once they're already talking to
    // him. Strip it rather than sending "jarvis" to the model as a question.
    if (BARE_NAME.test(text)) {
      listen(AWAIT_SPEECH_MS)
      return
    }
    const said = text.replace(LEADING_NAME, '').trim()
    if (!said) {
      listen(AWAIT_SPEECH_MS)
      return
    }

    inputSource.current = 'voice'
    void respond(said)
  }

  const onPartial = (text: string) => {
    // Voice Mode off: nothing heard reaches a turn, even a transcript that
    // was already on its way when the switch went.
    if (!store.getState().voiceMode) return
    store.getState().setCaption(text)
  }

  /** The last error the voice loop put on screen, so its all-clear removes only that. */
  const voiceError = useRef('')
  const onVoiceError = (message: string) => {
    const s = store.getState()
    if (!message) {
      if (voiceError.current && s.error === voiceError.current) s.setError(null)
      voiceError.current = ''
      return
    }
    voiceError.current = message
    s.setError(message)
  }

  // -- the microphone, under Voice Mode ------------------------------------

  /**
   * Open the microphone and start the voice loop: wake word, recognition,
   * spoken interruption. Permission is asked for here, as at boot; refused,
   * the loop reports it and voice input stays unavailable.
   */
  const startListening = async () => {
    // In the tray the microphone is the background listener's.
    if (inTray.current) return
    const gen = ++voiceGen.current
    startingVoice.current = true
    try {
      await openVoice(gen)
    } finally {
      if (gen === voiceGen.current) startingVoice.current = false
    }
  }

  const openVoice = async (gen: number) => {
    // Waited for before the microphone opens: two captures at once is what
    // stalled the tray listener.
    await desktop()?.alwaysReady?.claimMic?.()
    if (gen !== voiceGen.current) return
    // The analyser is what makes the reactor pulse with your voice. It needs a
    // getUserMedia stream; speech recognition does not, and gets its own. So a
    // failure here costs the animation and nothing else — saying "voice input
    // is unavailable" was both alarming and untrue.
    try {
      await startAnalyser()
    } catch (err) {
      if (err instanceof MicReleasedError) {
        // A later start owns the claim now; only give back what is still ours.
        if (gen === voiceGen.current) desktop()?.alwaysReady?.voiceActive?.(false)
        return
      }
      console.warn(
        '[jarvis] no microphone stream — the reactor will not pulse with your ' +
          'voice. Speech recognition is unaffected.',
      )
    }
    if (gen !== voiceGen.current) return
    let v: Awaited<ReturnType<typeof startVoice>>
    try {
      v = await startVoice({
        mode,
        settings: () => store.getState().voiceSettings,
        onWake,
        onInterrupt,
        onHearing,
        onPartial,
        onUtterance,
        onError: onVoiceError,
        onStatus: (m) => store.getState().setMic(m),
        window: () => listenWindow.current,
      })
    } catch (err) {
      // Nothing is listening here, so the tray listener must have it back,
      // and the stream the analyser opened goes with it.
      if (gen === voiceGen.current) {
        releaseMic()
        desktop()?.alwaysReady?.voiceActive?.(false)
      }
      throw err
    }
    // Switched off (or on and off again) while that was starting.
    if (gen !== voiceGen.current || !store.getState().voiceMode) {
      v.cancel()
      v.stop()
      return
    }
    voice.current = v
    // The background listener stood down for this; it is needed back if this did not start.
    if (!v.live()) desktop()?.alwaysReady?.voiceActive?.(false)
  }

  /**
   * Voice Mode off: recognition stopped and not restarted, anything half-heard
   * thrown away, the microphone released. Typed chat is untouched.
   */
  const stopListening = () => {
    clearBootPrefix()
    voiceGen.current++
    startingVoice.current = false
    voice.current?.cancel()
    voice.current?.stop()
    voice.current = null
    releaseMic()
    desktop()?.alwaysReady?.voiceActive?.(false)
    const s = store.getState()
    s.setMic(null)
    s.setCaption('')
    if (s.phase === 'listening' || s.phase === 'waking') {
      clearIdle()
      s.setPhase('dormant')
    }
  }

  /**
   * Retry microphone: let go of the device and open it afresh — a fresh
   * permission check, the current default device, a new voice loop. What a
   * mechanic would otherwise do by restarting the app.
   */
  const retryMic = () => {
    if (!store.getState().voiceMode) return
    console.info('[jarvis] voice: microphone retry requested')
    stopListening()
    store.getState().setError(null)
    void startListening()
  }

  /**
   * The microphone follows the state (lib/voiceStandby.ts): held while there is
   * a conversation, and while there is none and nothing else is listening;
   * given back to the tray wake listener a moment after he goes dormant.
   */
  const cancelHandover = () => {
    if (handover.current) clearTimeout(handover.current.timer)
    handover.current = null
  }

  const cancelRetry = () => {
    if (retryTimer.current) clearTimeout(retryTimer.current)
    retryTimer.current = null
  }

  /** A failed trial is tried again later while he stays dormant: bounded, and never over speech or a loading engine. */
  const scheduleRetry = (ms = HANDOVER_RETRY_MS) => {
    if (retryTimer.current || handoverRetries.current >= HANDOVER_RETRIES) return
    retryTimer.current = setTimeout(() => {
      retryTimer.current = null
      const s = store.getState()
      if (micDecision({ phase: s.phase, voiceMode: s.voiceMode, inTray: inTray.current, trayStandby: trayStandby.current }) !== 'release') return
      if (!handoverFailed.current) return
      if (startingVoice.current) return scheduleRetry(HANDOVER_RETRY_BUSY_MS)
      if (!voice.current) return
      if (voice.current.pending() || voice.current.held()) return scheduleRetry(HANDOVER_RETRY_BUSY_MS)
      handoverRetries.current++
      console.info(`[jarvis] standby handover retry n=${handoverRetries.current}`)
      handoverFailed.current = false
      syncMic()
    }, ms)
  }

  const reclaimHandover = () => {
    const trial = handover.current
    if (!trial) return
    const gapStart = trial.confirmed ? Date.now() : trial.started
    cancelHandover()
    handoverFailed.current = true
    scheduleRetry(HANDOVER_RETRY_MS)
    if (micDecision({ phase: store.getState().phase, voiceMode: store.getState().voiceMode, inTray: inTray.current, trayStandby: trayStandby.current }) === 'release') {
      if (!voice.current && !startingVoice.current) {
        void startListening().then(() => {
          if (voice.current) console.info(`[jarvis] standby deaf gap ms=${Math.max(0, Date.now() - gapStart)}`)
        })
      }
    }
  }

  const syncMic = () => {
    const s = store.getState()
    const d = micDecision({ phase: s.phase, voiceMode: s.voiceMode, inTray: inTray.current, trayStandby: trayStandby.current })
    if (d !== 'release') {
      cancelHandover()
      cancelRetry()
      handoverRetries.current = 0
      handoverFailed.current = false
    }
    if (d !== 'release' && releaseTimer.current) {
      clearTimeout(releaseTimer.current)
      releaseTimer.current = null
    }
    if (d === 'hold') {
      if (!voice.current && !startingVoice.current) void startListening()
    } else if (d === 'release' && !voice.current && !startingVoice.current && !handover.current) {
      void startListening().then(() => { if (voice.current) syncMic() })
    } else if (d === 'release' && !handoverFailed.current && voice.current && !releaseTimer.current) {
      releaseTimer.current = setTimeout(function release() {
        releaseTimer.current = null
        const now = store.getState()
        const still = micDecision({ phase: now.phase, voiceMode: now.voiceMode, inTray: inTray.current, trayStandby: trayStandby.current })
        if (still !== 'release' || !voice.current) return
        // Words still on their way to the recogniser are not thrown away.
        if (voice.current.pending() || voice.current.held()) {
          releaseTimer.current = setTimeout(release, 500)
          return
        }
        const started = Date.now()
        const timer = setTimeout(reclaimHandover, 3000)
        handover.current = { started, confirmed: false, timer }
        stopListening()
      }, RELEASE_AFTER_MS)
    }
  }

  // -- power on -------------------------------------------------------------

  const powerOn = async () => {
    // The ignition button and the space bar can both land here, and the phase
    // only moves after the first await — so without this a double press boots
    // twice, arming two voice loops and two download polls.
    if (booting.current) return
    booting.current = true

    try {
      await ignite()
    } catch (err) {
      // The guard must not outlive a failed boot. Audio unlock can be refused,
      // the microphone prompt dismissed, the bridge unreachable at the wrong
      // moment — and with the flag still latched the ignition button was dead
      // for the rest of the page, recoverable only by reloading. Reset it and
      // put the button back so the user can simply press it again.
      booting.current = false
      // A tray wake does not outlive the start-up it began.
      wokeFromTray.current = false
      heardWhileBooting.current = ''
      console.error('[jarvis] power-up failed:', err)
      store.getState().setPhase('offline')
      store
        .getState()
        .setError(
          err instanceof Error
            ? `Power-up failed: ${err.message}`
            : 'Power-up failed. Click to try again.',
        )
    }
  }

  const ignite = async () => {
    const s = store.getState()

    // Must happen inside the click handler — browsers won't start an
    // AudioContext or speech synthesis without a user gesture.
    await sfx.unlockAudio()
    sfx.play('boot')
    // The score. Must be started from inside this click handler for the same
    // reason as the rest of the audio.
    music.enable()
    // The intro, in his own voice and ready recorded so the loading screen
    // never waits for it. Not when "Hey Jarvis" from the tray started this:
    // the user is talking now (see wokeFromTray).
    if (!wokeFromTray.current) playIntro(startupGreeting())
    // The replies to his name that carry the owner's name, generated while
    // nothing else is speaking (primePhrases waits), so a later "Jarvis" is
    // answered at once and the greeting is never held up.
    primeOwnerPhrases()
    music.startAmbient()

    // The loading screen appears with this phase; its minimum time on screen
    // is counted from here.
    const shownAt = Date.now()
    s.setBootProgress(null)
    s.setPhase('boot')

    watchServers((servers) => store.getState().setConnected(servers))
    watchPanels((panel) => store.getState().pushPanel(panel))
    watchBlades((blade) => store.getState().pushBlade(blade))

    /**
     * Pictures for the answer being given. Parsed strictly — it is model
     * output — and a request with nothing usable in it shows nothing rather
     * than failing: the explanation does not depend on its pictures.
     */
    watchVisuals(async (raw) => {
      const id = answerId.current
      const req = parseVisualRequest(raw)
      if (!id || !req) return { summary: 'Nothing was shown: the request named no usable component.' }
      const set = resolveRequest(req, REGISTRY, newId(), 'tool')
      store.getState().setVisuals(id, set)
      return { summary: summarise(set) }
    })

    /**
     * Opening a site. The address comes from the fixed table in lib/web, never
     * from the model, and the link is kept beside the answer whether or not
     * the tab opened, so a blocked pop-up is one click from working.
     */
    watchOpenLink((raw) => {
      const id = answerId.current
      const link = buildLink(raw)
      if (!id || !link) return { error: 'That is not a site I can open.' }
      const opened = openInNewTab(link.url)
      // The answer's bubble normally appears with its first word. The model is
      // told the link is on screen now, and the turn may never produce a word
      // at all, so the bubble is opened here if it is not there yet.
      store.getState().ensureTurn(id)
      store.getState().addWebNote(id, { kind: 'link', label: link.label, url: link.url, opened })
      return { summary: describeOpen(link, opened) }
    })

    /**
     * A garage records proposal from the model. Untrusted, and handled like
     * the local commands: previewed on screen, confirmed by the mechanic. The
     * reply says what is on screen and carries no record details.
     */
    watchGarage(async (raw) => ({ summary: await proposeFromModel(raw) }))

    /** A web service turned JARVIS away. Said on screen, by name. */
    watchDenied((d) => {
      const id = answerId.current
      if (!id) return
      store.getState().ensureTurn(id)
      store.getState().addWebNote(id, { kind: 'denied', service: d.service, status: d.status, reason: d.reason })
    })

    /**
     * JARVIS asking to see something.
     *
     * Announced on screen for as long as it takes, with whatever he said he was
     * looking for. The camera's own light is on too, but a hardware light that
     * appears with no explanation is exactly the thing that makes people
     * distrust an assistant — so the interface says it before they have to ask.
     */
    watchCapture(async (req) => {
      const note =
        req.mode === 'watch'
          ? req.when === 'past'
            ? req.reason || 'reviewing the last few seconds'
            : `${req.reason || 'watching'} · ${req.seconds}s`
          : req.reason || 'taking a look'
      store.getState().setLooking(note)

      // The past is only available if something has been remembering it, and
      // that only happens while the camera is on screen. Answering plainly
      // beats opening the camera and recording the next few seconds instead,
      // which is a different question from the one that was asked.
      if (req.mode === 'watch' && req.when === 'past' && camera.bufferedSeconds() < 1) {
        store.getState().setLooking(null)
        return {
          error:
            'There is no recent footage — the camera has to be open on screen ' +
            'for me to remember what just happened. Ask me to open the camera, ' +
            'and I can watch from then on.',
        }
      }

      // Held for the whole capture. Without this the stream can be torn down by
      // whoever else was using it half way through a six-second watch.
      let held = false
      try {
        await camera.holdCamera()
        held = true
        if (req.mode === 'look') return camera.grabFrame()
        if (req.when === 'past') {
          const grid = camera.recentGrid(req.seconds, 9)
          return grid ?? { error: 'There is not enough recent footage to review.' }
        }
        return await camera.watchAhead(req.seconds, 9)
      } catch (err) {
        return {
          error:
            (err as DOMException)?.name === 'NotAllowedError'
              ? 'The camera is not permitted, so I cannot see anything.'
              : `The camera could not be read: ${(err as Error)?.message ?? err}`,
        }
      } finally {
        if (held) camera.releaseCamera()
        store.getState().setLooking(null)
      }
    })

    // The interface is JARVIS's to drive. These arrive out of band, pushed
    // mid-turn the way panels are, so a command can retint the reactor or put
    // something into orbit while he is still speaking the sentence about it.
    watchUi((op, args) => {
      const s = store.getState()
      const a = (args ?? {}) as Record<string, never>
      switch (op) {
        case 'patch':
          s.applyUi(args)
          break
        case 'orbit':
          if (a.action === 'add') s.addOrbit(args)
          else if (a.action === 'remove') s.removeOrbit(String(a.id))
          else s.clearOrbits()
          break
        case 'effect':
          s.fireEffect(a.kind)
          break
        case 'reset':
          s.resetUi()
          break
        case 'screen':
          s.clearScreen(a.what ?? 'all')
          break
        default:
          console.warn('[jarvis] unknown ui op:', op, args)
      }
    })
    // In bridge mode the conversation lives in the agent session, which is tied
    // to the socket — so a drop silently wipes his memory while the transcript
    // on screen still shows it. Better to say so than to let him quietly forget.
    // Connected, so ask the backend whether Claude itself can answer: the
    // status shows "Not configured" rather than "Online" when it cannot.
    const learnAi = () => void readAiStatus().then((ai) => store.getState().setAi(ai))
    watchConnection((state) => {
      if (state === 'open') {
        // The first connection, made late: the backend was still starting when
        // the boot gave up waiting, or the first question dialled it.
        store.getState().setLink('online')
        store.getState().setConnected(connectedLabels())
        const err = store.getState().error
        if (err && /backend|bridge/i.test(err)) store.getState().setError(null)
        learnAi()
      } else if (state === 'lost') {
        store.getState().setLink('offline')
        store.getState().setError('Bridge connection lost — reconnecting.')
      } else if (state === 'reconnected') {
        // A new agent session is a new conversation: open cases are told
        // their scan again rather than assumed remembered.
        useScan.getState().newConversation()
        detailTold.forget()
        store.getState().setLink('online')
        learnAi()
        store
          .getState()
          .setError('Bridge reconnected. The previous conversation was not kept.')
      }
    })
    s.setLink('connecting')
    const warming = warm()
      // Direct mode with no key has nothing to warm and resolves at once — it
      // must not report itself online on the way past.
      .then(() => {
        if (usingBridge || env.anthropicKey) store.getState().setLink('online')
        if (usingBridge) learnAi()
      })
      .catch((err: Error) => {
        store.getState().setLink('offline')
        s.setError(err.message)
      })

    if (!usingBridge && !env.anthropicKey) {
      s.setLink('offline')
      s.setError(
        'No Anthropic API key — copy .env.example to .env.local and set VITE_ANTHROPIC_API_KEY.',
      )
    }

    // Load the voice now, so the first thing he says is not waiting for it.
    // Deliberately not awaited: nothing about the start-up depends on it.
    voiceEngine.warm()

    // The loading screen (Boot.tsx) stays up for the real start-up steps and
    // for at least BOOT_MIN_MS, and comes down the moment both are true.
    // Its bar moves only as each step really finishes.
    const STEPS = 3
    const stepDone = (n: number) => store.getState().setBootProgress(n / STEPS)
    store.getState().setBootProgress(0)

    // 1. The backend. Waited for up to BOOT_BACKEND_CEILING_MS from the screen
    // appearing (what the old boot sequence allowed in total). A backend still
    // starting after that keeps being dialled in the background
    // (connectWhileStarting) and the status changes by itself when it answers.
    const backendSettled = await Promise.race([
      warming.then(() => true),
      new Promise<false>((r) => setTimeout(() => r(false), Math.max(0, BOOT_BACKEND_CEILING_MS - (Date.now() - shownAt)))),
    ])
    if (backendSettled) stepDone(1)
    store.getState().setConnected(connectedLabels())
    store.getState().setVoice(currentVoiceName())

    // 2. Ask the bridge which speech engines exist before the loop starts, so
    // the first turn already uses ElevenLabs when a key is present and the
    // browser fallback when it is not — no flag, no reload.
    await probeCapabilities()
    stepDone(2)

    // 3. The voice loop runs while Voice Mode is on; off, the microphone is
    // never opened and JARVIS is typed to.
    if (store.getState().voiceMode) await startListening()
    stepDone(3)

    // Ready. Hold the screen only for whatever is left of its minimum.
    const readyMs = Date.now() - shownAt
    const left = BOOT_MIN_MS - readyMs
    if (left > 0) await new Promise((r) => setTimeout(r, left))

    console.info(
      `[jarvis] loading screen: ready after ${readyMs}ms, closed after ${Date.now() - shownAt}ms` +
        (backendSettled ? '' : ' (backend still starting)'),
    )
    store.getState().setPhase('dormant')
  }

  // -- clap to start --------------------------------------------------------

  /**
   * A clap brings him up, as an alternative to the button.
   *
   * Only while the ignition screen is showing, and torn down the moment he
   * boots — the microphone is about to belong to the voice loop, and two
   * analysers arguing over the same stream is how you get an assistant that
   * hears half of what you say.
   *
   * Deliberately silent about failure. If the microphone is refused, or has not
   * been granted yet, the button is still right there; announcing an error
   * about a feature nobody asked for would be worse than quietly doing without.
   */
  useEffect(() => {
    // Listening for a clap is still listening: not with Voice Mode off.
    if (phase !== 'offline' || !store.getState().voiceMode) return
    // In the tray the microphone is the background listener's.
    if (inTray.current) return
    let live: { stop: () => void } | null = null
    let gone = false
    const stop = () => {
      gone = true
      live?.stop()
      live = null
    }
    stopClap.current = stop
    // Claimed before the microphone opens, as the voice loop does: a capture
    // opened behind the tray listener's back is what stalled it. The voice
    // loop's own claim is idempotent, so this needs no release of its own.
    void (async () => {
      await desktop()?.alwaysReady?.claimMic?.()
      if (gone || inTray.current) return
      const l = await listenForClap(() => {
        if (!gone) void powerOn()
      })
      if (gone || inTray.current) l.stop()
      else live = l
    })()
    return () => {
      stop()
      if (stopClap.current === stop) stopClap.current = null
      // Nothing took the microphone over from the clap listener: give it back.
      if (!store.getState().voiceMode) desktop()?.alwaysReady?.voiceActive?.(false)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [phase, trayGeneration])

  // -- Always Ready -----------------------------------------------------------

  /**
   * "Hey Jarvis" heard by the desktop app's background listener — possibly
   * with this window opened just for it. Treated like the Space bar: power up
   * from the ignition screen and answer once booted, answer from standby, and
   * leave him be if he is already listening or answering (the page's own wake
   * word heard the same words and got there first). The phrase was heard
   * outside the page and is never sent anywhere as a question.
   */
  useEffect(() => {
    const ready = desktop()?.alwaysReady
    if (!ready) return
    let waiting: (() => void) | null = null
    const answerOnceBooted = () => {
      waiting?.()
      wokeFromTray.current = true
      heardWhileBooting.current = ''
      // A start-up that never finishes. Not silent: anything heard is dropped
      // with a line in the log, and listening during start-up stops.
      const give = setTimeout(() => {
        if (heardWhileBooting.current) console.info('[jarvis] always ready: start-up took over 60s; what was said during it was dropped')
        heardWhileBooting.current = ''
        waiting?.()
      }, 60_000)
      const unsubscribe = store.subscribe((s) => {
        if (s.phase !== 'dormant') return
        waiting?.()
        const said = heardWhileBooting.current
        heardWhileBooting.current = ''
        // Still talking, or words still on their way to the recogniser: no
        // greeting over them (it would make the rest of the sentence his).
        // Asked of the voice loop, not read off the indicator: while the speech
        // model loads in a freshly opened window the indicator says "loading"
        // with the command queued behind it, and greeting then turned the
        // command, transcribed a moment later, into "heard over him".
        const mid = Boolean(voice.current?.held() || voice.current?.pending())
        console.info(`[jarvis] always ready: booted, ${said ? 'answering what was said during start-up' : mid ? 'still hearing the command' : 'greeting'}`)
        if (said && mid) {
          // Part finished, part still being said: one command, not two. The
          // first part waits for the rest, or goes alone if nothing follows.
          onWake('', { greet: false })
          clearBootPrefix()
          bootPrefix.current = said
          // Goes alone only once nothing more is on its way.
          const sendAlone = () => {
            bootPrefixTimer.current = null
            if (!bootPrefix.current) return
            if (voice.current?.held() || voice.current?.pending()) {
              bootPrefixTimer.current = setTimeout(sendAlone, 1000)
              return
            }
            const p = bootPrefix.current
            clearBootPrefix()
            if (store.getState().phase === 'listening') onUtterance(p)
          }
          bootPrefixTimer.current = setTimeout(sendAlone, 8000)
        } else if (said) {
          onWake('', { greet: false })
          onUtterance(said)
        } else if (mid) onWake('', { greet: false })
        else onWake('', { greet: true })
      })
      waiting = () => {
        clearTimeout(give)
        unsubscribe()
        wokeFromTray.current = false
        waiting = null
      }
    }
    const off = ready.onWake(() => {
      const phase = store.getState().phase
      console.info(`[jarvis] always ready: wake from the desktop (${phase})`)
      // Back from the tray by voice: he answers, as he does after a fresh start.
      const fromTray = Date.now() - backFromTrayAt.current < 3000
      if (phase === 'offline') {
        // Before power-on, so start-up already knows it was woken by voice.
        answerOnceBooted()
        void powerOn()
      } else if (phase === 'boot') answerOnceBooted()
      else if (phase === 'dormant') onWake('', { greet: fromTray })
    })
    return () => {
      off()
      waiting?.()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- closed to the tray -----------------------------------------------------

  // The window stays alive in the tray, but it must not keep the microphone,
  // the camera or go on talking behind the person's back. The conversation
  // stays, and voice picks up again when the window comes back.
  useEffect(() => {
    const ready = desktop()?.alwaysReady
    if (!ready?.onWindowVisible) return
    return ready.onWindowVisible((visible) => {
      if (visible === !inTray.current) return
      inTray.current = !visible
      if (!visible) stopClap.current?.()
      setTrayGeneration((generation) => generation + 1)
      const s = store.getState()
      // The HUD: the core settles while hidden; the task and its result stay
      // as they are, so coming back shows exactly where things got to.
      useAssistant.getState().setSleeping(!visible)
      if (!visible) {
        cancelHandover()
        if (releaseTimer.current) clearTimeout(releaseTimer.current)
        releaseTimer.current = null
        // A walk-through speaking now keeps its place but stops talking; it
        // must also give the conversation back, as a finished answer does,
        // or the phase stays 'speaking' and the restored window only hears
        // its wake word.
        const walkWasTalking = walking() && s.phase === 'speaking' && walker.current.state()?.status === 'playing'
        walker.current.interrupted()
        researchWalker.current.interrupted()
        if (walkWasTalking) {
          clearIdle()
          speaker.current = null
          // A message typed while it spoke is still the user's: back in the box.
          if (queued.current) {
            s.setDraft(s.draft ? `${queued.current} ${s.draft}` : queued.current)
            queued.current = ''
          }
          s.setPhase('dormant')
        }
        console.info('[jarvis] window hidden to the tray: releasing the microphone')
        setVoiceOutput(false)
        // Ends the turn's claim on the speakers too: a reply still finishing
        // must not start a new speaker once the window is back.
        audioEpoch.current++
        cancelAllSpeech()
        speaker.current = null
        music.stopAll()
        sfx.stopAmbient()
        if (s.gestures) {
          hands.disableHands()
          s.setGestures(false)
        }
        // Reports the release to the shell, which then starts the tray listener.
        stopListening()
        return
      }
      handoverFailed.current = false
      backFromTrayAt.current = Date.now()
      setVoiceOutput(voiceAllowed({ voiceMode: s.voiceMode, voiceResponse: s.voiceResponse }).speak)
      syncMic()

    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- research: bridge frames in, spoken milestones out ------------------------

  useEffect(() => {
    attachResearch()
    setResearchHooks({
      onCreated: () => researchLatest.current.say(ackLine()),
      onRejected: (code) => researchLatest.current.say(failureLine(code)),
      onReady: (report) => announceReady(report, { hidden: () => inTray.current, say: researchLatest.current.say, sayHidden: researchLatest.current.sayHidden }),
      onFailed: (code) => researchLatest.current.say(failureLine(code)),
      onCancelled: () => researchLatest.current.say(cancelledLine()),
    })
    setResearchCommandHandler((cmd) => researchLatest.current.run(cmd))
    return () => {
      setResearchCommandHandler(null)
      setResearchHooks({})
    }
  }, [])

  // -- the assistant HUD's controls -------------------------------------------

  useEffect(() => {
    setControls({
      stop: () => {
        if (walking()) walker.current.stop()
        if (researchWalker.current.state()) researchWalker.current.stop()
        if (isBusy(store.getState().phase)) cutIn()
      },
      ask: (text) => submitText(text),
      walkthrough: () => {
        if (isBusy(store.getState().phase)) return
        startWalk(resultInView())
      },
      walk: {
        next: () => walker.current.next(),
        previous: () => walker.current.previous(),
        // Pausing hands the conversation back through the walker's onRelease.
        pause: () => walker.current.pause(),
        resume: () => walker.current.resume(),
        stop: () => walker.current.stop(),
      },
    })
    // What Garage Records reports about a preview — saved, failed, cancelled —
    // is what the HUD shows about it, whichever screen it was confirmed on.
    return followGarage((fn) =>
      useGarage.subscribe((next, prev) => fn({ pending: next.pending, outcome: next.outcome }, { pending: prev.pending, outcome: prev.outcome })),
    )
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- voice response -------------------------------------------------------

  // Off means nothing is spoken from now on, including whatever was mid-air.
  // The answer itself carries on streaming to the screen.
  const voiceResponse = useStore((s) => s.voiceResponse)
  const voiceMode = useStore((s) => s.voiceMode)
  useEffect(() => {
    const allowed = voiceAllowed({ voiceMode, voiceResponse })
    setVoiceOutput(allowed.speak && !inTray.current)
    // The answer in flight, if any, stays silent from here on: it neither
    // carries on nor restarts part way through.
    audioEpoch.current++
    if (!allowed.speak) silence()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, voiceResponse])

  // -- voice mode ---------------------------------------------------------------

  // The master switch. Before boot there is no loop to start or stop: power-on
  // reads the setting itself.
  const booted = phase !== 'offline' && phase !== 'boot'
  useEffect(() => {
    if (!booted) return
    if (voiceMode) syncMic()
    else {
      syncMic()
      stopListening()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [voiceMode, booted])

  // Standing by with Always Ready on, the tray listener hears the wake phrase:
  // follow the phase, and re-read whether it can (the setting may change).
  useEffect(() => {
    let alive = true
    const onListener = desktop()?.alwaysReady?.onListener
    const unsubscribeListener = onListener?.((listening) => {
      const trial = handover.current
      if (!trial) return
      if (listening) {
        if (!trial.confirmed) {
          trial.confirmed = true
          handoverRetries.current = 0
          clearTimeout(trial.timer)
          console.info(`[jarvis] standby deaf gap ms=${Math.max(0, Date.now() - trial.started)}`)
        }
        // Before confirmation, 'not listening' is the listener's normal 'starting': only the 3 s timeout decides.
      } else if (trial.confirmed) reclaimHandover()
    })
    const check = () =>
      void trayStandbyAvailable(desktop(), navigator.userAgent).then((ok) => {
        if (!alive) return
        trayStandby.current = ok
        syncMic()
      })
    check()
    const off = store.subscribe((s, prev) => {
      if (s.phase !== prev.phase) {
        if (s.phase === 'dormant') handoverFailed.current = false
        syncMic()
      }
    })
    const poll = setInterval(check, 30_000)
    return () => {
      alive = false
      unsubscribeListener?.()
      cancelHandover()
      cancelRetry()
      off()
      clearInterval(poll)
      if (releaseTimer.current) clearTimeout(releaseTimer.current)
      releaseTimer.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // -- level pump + keys ----------------------------------------------------

  useEffect(() => {
    let raf = 0

    const pump = () => {
      const st = store.getState()
      // While speaking, follow JARVIS's own output rather than the mic, so the
      // orb lip-syncs instead of reacting to room noise.
      const lvl =
        st.phase === 'speaking' && speaker.current
          ? speaker.current.level()
          : micLevel()
      st.setLevel(lvl)
      raf = requestAnimationFrame(pump)
    }
    pump()

    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return

      // V auditions the next British voice installed on this machine. Which
      // ones exist varies per Mac, so hearing them beats trusting a ranking.
      // G puts the camera on and starts tracking hands. Off by default and
      // never implicit: a webcam that turns itself on because an interface
      // thought it might be useful is not a trade anyone agreed to.
      if (e.key === 'g' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        const on = store.getState().gestures
        if (on) {
          hands.disableHands()
          store.getState().setGestures(false)
        } else {
          store.getState().setError(null)
          void hands
            .enableHands()
            .then(() => store.getState().setGestures(true))
            .catch((err: Error) => {
              store.getState().setGestures(false)
              store
                .getState()
                .setError(
                  err?.name === 'NotAllowedError'
                    ? 'Camera access denied — gesture control is unavailable.'
                    : `Gesture control failed to start: ${err?.message ?? err}`,
                )
            })
        }
        return
      }

      // T speaks a fixed line, bypassing the wake word, the recogniser and the
      // model entirely. When "I can't hear him" is the report, this is the one
      // keypress that separates a broken voice engine from a broken voice loop
      // — and it prints the verdict rather than making you infer it.
      if (e.key === 't' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        silence()
        const t = createSpeaker()
        speaker.current = t
        t.say('Audio test. If you can hear this, speech output is working.')
        void t.end().then(() => {
          const d = (window as unknown as Record<string, Record<string, unknown>>).__tts
          console.info('[jarvis] audio test →', d)
          if (d && d.started === 0 && d.rescued === 0) {
            store.getState().setError(
              `No sound produced. engine=${d.engine} voice=${d.voice} error=${d.lastError || 'none'}`,
            )
          }
        })
        return
      }

      // Enter is the Finish button: send what has been said without waiting
      // out the silence. The one key push-to-talk cannot do without.
      if (e.key === 'Enter' && !e.repeat) {
        const phase = store.getState().phase
        if (phase === 'listening' || phase === 'waking') {
          e.preventDefault()
          finishTurn()
        }
        return
      }

      // Escape stands the whole thing down — the one thing the old build had
      // no key for at all.
      if (e.key === 'Escape') {
        // Already used to close the composer, a result or an area (Presence.tsx).
        if (e.defaultPrevented) return
        e.preventDefault()
        if (store.getState().phase !== 'offline') goDormant()
        return
      }

      // Space starts a turn without the wake word. Worth using while filming so
      // a missed wake word doesn't cost a take.
      if (e.code !== 'Space' || e.repeat) return
      e.preventDefault()

      const phase = store.getState().phase
      if (phase === 'offline') {
        void powerOn()
      } else if (phase === 'boot') {
        /* ignore — the boot sequence owns the phase until it finishes */
      } else if (!store.getState().voiceMode) {
        // Typed chat only: Space is a talk key, and there is nothing to talk to.
        beginTurn()
      } else if (
        phase === 'thinking' ||
        phase === 'tooling' ||
        phase === 'speaking'
      ) {
        cutIn()
        listen(AWAIT_SPEECH_MS)
      } else {
        onWake('')
      }
    }
    window.addEventListener('keydown', onKey)

    return () => {
      cancelAnimationFrame(raf)
      window.removeEventListener('keydown', onKey)
      clearIdle()
      voice.current?.stop()
      speaker.current?.cancel()
      // The camera must not outlive the page that turned it on.
      hands.disableHands()
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <>
      <Scene />
      <Shell onAsk={submitText} onMicRetry={retryMic} />
      <ScanWorkspace onAsk={submitText} />
      <GarageRecords />
      <Hud />
      <ResearchCard />
      <ResearchWorkspace />
      <Boot />
      <Diagnostics />
      <Presence onSend={submitText} onTalk={beginTurn} onFinish={finishTurn} onMicRetry={retryMic} />
      <Lightbox />
      <Ignition onStart={() => void powerOn()} />
    </>
  )
}
