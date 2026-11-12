import { useEffect, useState } from 'react'
import { useStore } from '../store'
import { stages, timing, type Trace } from '../lib/timing'
import { TIERS, corePerf } from '../lib/assistant/coreQuality'

/**
 * The "why can't he hear me / why can't I hear him" panel.
 *
 * Both halves of the voice loop fail silently by nature. Speech recognition
 * that ignores you and speech synthesis that produces no sound look identical
 * from the outside — nothing throws, nothing logs, the interface carries on as
 * though it were working. Every bug in this loop has therefore cost a round
 * trip of guesswork, and that is the actual problem this fixes: it is not a
 * developer toy, it is the instrument that turns "it doesn't work" into a
 * specific, answerable fact.
 *
 * Press D to show it. It polls rather than subscribing, because the two
 * diagnostic records are plain mutable objects written from outside React —
 * that is deliberate, since the whole point is to observe the loop without
 * changing its timing.
 */

type VoiceDiag = {
  running: boolean
  sessions: number
  heard: string
  heardAt: number
  lastError: string
  wakes: number
  mode: string
  dropped: string
  accepted: number
  restarts: number
  idleMs: number
}

type TtsDiag = {
  engine: string
  spoken: number
  started: number
  failures: number
  lastError: string
  nativeBroken: boolean
  rescued: number
  voice: string
  lastText: string
}

/** A duration for the latency rows: ms under a second, seconds above. */
const dur = (ms: number | null | undefined) =>
  ms == null ? '—' : ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(2)}s`

/** Worth a second look. Not a verdict — a diagnosis is allowed to think. */
const SLOW_MS = 2500

/** Which brain answered, and on what. */
function routeOf(t: Trace): string {
  if (t.route === 'local') return 'local — no model call'
  const b = t.bridge
  if (!b) return t.abandoned ? 'model · cut off' : 'model · waiting…'
  return `${b.profile ?? '?'} (${b.why ?? '—'}) · ${b.model ?? '?'} at ${b.effort ?? '?'}`
}

/**
 * The last turn, stage by stage, in the order the time is spent. Each stage
 * that has no meaning for the turn (no speech end on a typed question, no
 * bridge figures for a local one) shows a dash rather than a zero.
 */
function Latency() {
  const [last, ...earlier] = timing.traces
  if (!last) return <Row k="last turn" v="— none yet" />
  const st = stages(last)
  const b = last.bridge
  const slow = (v: number | null) => v != null && v > SLOW_MS
  return (
    <>
      <Row k="question" v={`"${last.said.slice(0, 60)}${last.said.length > 60 ? '…' : ''}"`} />
      <Row k="route" v={routeOf(last)} />
      <Row k="silence wait" v={dur(st.endpointing)} bad={slow(st.endpointing)} />
      <Row k="transcript in" v={dur(st.transcription)} />
      <Row k="to bridge" v={dur(st.handoff)} />
      <Row k="bridge queue" v={dur(st.bridgeQueue)} bad={slow(st.bridgeQueue)} />
      <Row k="api first byte" v={dur(st.firstByte)} bad={slow(st.firstByte)} />
      <Row k="think + tools" v={dur(st.toFirstWord)} bad={slow(st.toFirstWord)} />
      <Row k="first text" v={dur(st.firstText)} bad={slow(st.firstText)} />
      <Row k="text on screen" v={dur(st.display)} />
      <Row k="text to voice" v={dur(st.voice)} bad={slow(st.voice)} />
      <Row k="first sound" v={dur(st.perceived)} bad={slow(st.perceived)} />
      <Row k="answer heard" v={dur(st.toAnswer)} bad={slow(st.toAnswer)} />
      <Row k="complete" v={dur(st.total)} />
      {b?.tools?.length ? (
        <Row k="tools" v={b.tools.map((x) => `${x.name.replace(/^mcp__/, '')} ${dur(x.ms)}`).join(', ')} />
      ) : null}
      {b && (
        <Row
          k="model calls"
          v={`${b.apiCalls ?? '—'} · in ${b.inputTokens ?? '—'} + cache ${b.cacheRead ?? '—'}/${b.cacheWrite ?? '—'} · out ${b.outputTokens ?? '—'}`}
        />
      )}
      {earlier.slice(0, 4).map((t) => {
        const e = stages(t)
        return (
          <Row
            key={t.seq}
            k={`#${t.seq} ${t.route === 'local' ? 'local' : (t.bridge?.profile ?? '—')}`}
            v={`answer ${dur(e.toAnswer)} · done ${dur(e.total)}${t.abandoned ? ' · cut off' : ''} · "${t.said.slice(0, 28)}"`}
          />
        )
      })}
    </>
  )
}

const ago = (t: number) => (t ? `${((Date.now() - t) / 1000).toFixed(1)}s ago` : '—')

function Row({ k, v, bad }: { k: string; v: string; bad?: boolean }) {
  return (
    <div className="diag-row">
      <span className="diag-k">{k}</span>
      <span className={bad ? 'diag-v diag-bad' : 'diag-v'}>{v}</span>
    </div>
  )
}

export function Diagnostics() {
  const [open, setOpen] = useState(false)
  const [, tick] = useState(0)
  const phase = useStore((s) => s.phase)

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName
      if (tag === 'INPUT' || tag === 'TEXTAREA') return
      if (e.key === 'd' && !e.repeat && !e.metaKey && !e.ctrlKey && !e.altKey) {
        e.preventDefault()
        setOpen((o) => !o)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  useEffect(() => {
    if (!open) return
    const id = setInterval(() => tick((n) => n + 1), 250)
    return () => clearInterval(id)
  }, [open])

  if (!open) return null

  const w = window as unknown as Record<string, unknown>
  const v = (w.__voice ?? {}) as Partial<VoiceDiag>
  const t = (w.__tts ?? {}) as Partial<TtsDiag>

  // The two verdicts worth stating outright, rather than making you infer them
  // from the numbers underneath.
  const earsOk = Boolean(v.running) && (v.accepted ?? 0) > 0
  const mouthOk = (t.started ?? 0) > 0 || (t.rescued ?? 0) > 0

  return (
    <div className="diag" aria-live="polite">
      <div className="diag-head">DIAGNOSTICS · D to close</div>

      <div className="diag-verdict">
        <span className={earsOk ? 'diag-ok' : 'diag-bad'}>
          {earsOk ? '● hearing you' : '● not hearing you'}
        </span>
        <span className={mouthOk ? 'diag-ok' : 'diag-bad'}>
          {mouthOk ? '● speaking' : '● no sound produced'}
        </span>
      </div>

      <div className="diag-sec">LISTENING</div>
      <Row k="recogniser" v={v.running ? 'running' : 'STOPPED'} bad={!v.running} />
      <Row k="sessions" v={String(v.sessions ?? 0)} />
      <Row
        k="silent for"
        v={`${((v.idleMs ?? 0) / 1000).toFixed(1)}s`}
        bad={(v.idleMs ?? 0) > 15000}
      />
      <Row k="forced restarts" v={String(v.restarts ?? 0)} bad={(v.restarts ?? 0) > 0} />
      <Row k="mode" v={`${v.mode ?? '—'} (phase ${phase})`} />
      <Row k="accepted" v={String(v.accepted ?? 0)} bad={(v.accepted ?? 0) === 0} />
      <Row k="wakes" v={String(v.wakes ?? 0)} />
      <Row k="last heard" v={v.heard ? `"${v.heard}" ${ago(v.heardAt ?? 0)}` : '— nothing yet'} bad={!v.heard} />
      <Row k="last drop" v={v.dropped || '—'} bad={Boolean(v.dropped)} />
      <Row k="error" v={v.lastError || '—'} bad={Boolean(v.lastError)} />

      <div className="diag-sec">LATENCY · last turn</div>
      <Latency />

      <div className="diag-sec">SPEAKING · press T to test</div>
      <Row k="engine" v={String(t.engine ?? 'system')} />
      <Row k="voice" v={String(t.voice || '—')} />
      <Row k="handed to OS" v={String(t.spoken ?? 0)} />
      <Row k="actually spoke" v={String(t.started ?? 0)} bad={(t.started ?? 0) === 0} />
      <Row k="failures" v={String(t.failures ?? 0)} bad={(t.failures ?? 0) > 0} />
      <Row k="cloud rescues" v={String(t.rescued ?? 0)} />
      <Row k="error" v={t.lastError || '—'} bad={Boolean(t.lastError)} />

      <div className="diag-sec">CORE · particle renderer</div>
      <Row k="frame rate" v={corePerf.paused ? 'paused (window hidden)' : `${corePerf.fps} fps · ${corePerf.frameMs} ms`} bad={!corePerf.paused && corePerf.fps > 0 && corePerf.fps < 45} />
      <Row k="particles" v={`${corePerf.particles.toLocaleString('en-GB')} (tier ${corePerf.tier + 1} of ${TIERS.length})`} bad={corePerf.tier > 0} />
      <Row k="pixel ratio" v={String(corePerf.dpr)} />
    </div>
  )
}
