import { useEffect, useRef } from 'react'
import { useState } from 'react'
import { gevClient, type GevCamera, type GevCard, type GevReply, type GevState } from '../lib/gev/client'
import { LAYERS } from '../lib/gev/catalog'
import { describeLine, feedWords } from '../lib/gev/speech'
import { openChoices, useGev } from '../gevStore'
import { useNav } from '../navStore'

/**
 * The God's Eye tab. The globe itself is a native view that main places over
 * the empty slot below (desktop/lib/gev-view.cjs); this component only tells
 * main where the slot is and shows what the view cannot: that it is starting,
 * or that the globe could not start. JARVIS runs the globe itself (nothing is
 * attached). Native views paint above the page, so the view is hidden while any
 * modal dialog is open.
 */

const modalOpen = () => !!document.querySelector('[aria-modal="true"]')

function useSlotLayout(slot: React.RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const el = slot.current
    if (!el) return
    let frame = 0
    const send = () => {
      frame = 0
      const r = el.getBoundingClientRect()
      void gevClient.layout({
        x: Math.max(0, Math.round(r.left)),
        y: Math.max(0, Math.round(r.top)),
        width: Math.max(0, Math.round(r.width)),
        height: Math.max(0, Math.round(r.height)),
        visible: !modalOpen(),
      })
    }
    const queue = () => {
      if (!frame) frame = requestAnimationFrame(send)
    }
    const resize = new ResizeObserver(queue)
    resize.observe(el)
    const modals = new MutationObserver(queue)
    modals.observe(document.body, { childList: true })
    window.addEventListener('resize', queue)
    queue()
    return () => {
      if (frame) cancelAnimationFrame(frame)
      resize.disconnect()
      modals.disconnect()
      window.removeEventListener('resize', queue)
      void gevClient.layout({ x: 0, y: 0, width: 0, height: 0, visible: false })
    }
  }, [slot])
}

const num = (v: number | null, d = 2) => (v === null ? '?' : v.toFixed(d))

/** What the globe was last seen looking at: numbers read back from it, not what was asked. */
function StatusLine({ camera }: { camera: GevCamera | null }) {
  if (!camera) return null
  const km = camera.heightM === null ? '?' : Math.round(camera.heightM / 1000).toLocaleString('en-GB')
  return (
    <p className="gev-status" data-testid="gev-status">
      Looking at {num(camera.lookLat ?? camera.eyeLat)}, {num(camera.lookLon ?? camera.eyeLon)} · {km} km up
    </p>
  )
}

function Note({ phase, reason, retry }: { phase: string; reason: string; retry: () => void }) {
  if (phase === 'ready') return null
  const down = phase === 'unavailable' || phase === 'degraded' || phase === 'failed'
  if (!down) return <p className="gev-note">{phase === 'starting' ? 'Starting the globe…' : 'Opening God’s Eye…'}</p>
  const title =
    phase === 'unavailable' ? 'The globe is not part of this copy of JARVIS' : phase === 'failed' ? 'The globe did not start' : 'The globe’s data service stopped'
  return (
    <div className="gev-note" role="status">
      <h2>{title}</h2>
      {reason && <p>Reason: {reason}</p>}
      {phase !== 'unavailable' && (
        <button type="button" className="gev-btn" onClick={retry}>
          Retry
        </button>
      )}
    </div>
  )
}

type Apply = (r: Partial<GevState> & { phase: GevState['phase']; reason?: string }) => void

const FEED_LABEL: Record<string, string> = { off: 'off', nominal: 'live', loading: 'loading', degraded: 'degraded', stale: 'stale', partial: 'partial', fallback: 'fallback', unavailable: 'unavailable' }
const lookAt = (c: GevCamera | null) => ({ lat: c?.lookLat ?? c?.eyeLat ?? null, lon: c?.lookLon ?? c?.eyeLon ?? null })

/** Search: the globe's own offline place list; an ambiguous name asks which one. */
function SearchBox({ say }: { say: (t: string) => void }) {
  const [q, setQ] = useState('')
  const choices = useGev((s) => s.choices)
  const go = async (e: React.FormEvent) => {
    e.preventDefault()
    const query = q.trim()
    if (!query) return
    const r = await gevClient.search(query)
    const p = r.places
    if (r.ok && p?.kind === 'one') say(gotoSay(await gevClient.goto(p.candidates[0].lat, p.candidates[0].lon, p.candidates[0].rangeM), `${p.candidates[0].name}, ${p.candidates[0].country}`))
    else if (r.ok && p?.kind === 'many') say(`${query} could be in several places. Pick one below.`)
    else say(r.reason === 'unknown-region' ? 'I can only narrow places down by country.' : p?.kind === 'none' && !r.reason ? `No place called ${query} in the offline list.` : 'Place lookup is unavailable right now.')
  }
  return (
    <form className="gev-search" onSubmit={(e) => void go(e)} role="search">
      <input className="gev-input" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search a place" aria-label="Search a place" maxLength={80} />
      <button type="submit" className="gev-btn">Go</button>
      {choices.length > 0 && openChoices().length > 0 && (
        <ul className="gev-list">
          {choices.map((c, i) => (
            <li key={`${c.name}${c.lat}`}>
              <button type="button" className="gev-btn gev-row" onClick={() => void gevClient.choose(i).then((r) => say(gotoSay(r, `${c.name}, ${c.country}`)))}>
                {c.name}, {c.country}
              </button>
            </li>
          ))}
        </ul>
      )}
    </form>
  )
}

const gotoSay = (r: GevReply, name: string) => (r.reason === 'no-pending' ? 'Those place choices have expired. Search again.' : r.verified ? `Over ${name}.` : `The globe did not confirm moving to ${name}.`)

function Layers({ say }: { say: (t: string) => void }) {
  const rows = useGev((s) => s.rows)
  return (
    <ul className="gev-layers" aria-label="Layers">
      {LAYERS.map((l) => {
        const row = rows.find((r) => r.id === l.id)
        const on = row?.enabled === true
        return (
          <li key={l.id} className="gev-layer">
            <button type="button" className="gev-switch" role="switch" aria-checked={on} aria-label={l.name} onClick={() => void gevClient.layer(on ? 'remove' : 'add', l.id).then((r) => r.verified || say(`${l.name}: the globe did not confirm.`))} />
            <span className="gev-layer-name">{l.name}</span>
            {row && on && (
              <span className={`gev-feed gev-feed-${row.feedState}`} title={row.source}>
                {FEED_LABEL[row.feedState]} · {row.count.toLocaleString('en-GB')}
              </span>
            )}
            {row && on && row.source && <span className="gev-layer-src">{row.source}</span>}
          </li>
        )
      })}
    </ul>
  )
}

/** A camera or other selected item: what it is, whose it is and how fresh its picture is. */
function Card({ card }: { card: GevCard }) {
  return (
    <div className="gev-card" data-testid="gev-card">
      <strong>{card.name || 'Selected item'}</strong>
      {card.kind === 'camera' ? (
        <>
          <span>{[card.city, card.provider].filter(Boolean).join(' · ')}</span>
          <span className="gev-feedkind">{card.cameraKind || card.isVideo !== undefined ? feedWords(card) : ''}</span>
          {(card.creditLine || card.credit) && <span className="gev-credit">{card.creditLine || card.credit}</span>}
          {card.terms && <span className="gev-credit">Terms: {card.terms}</span>}
          {card.sourceStatus && card.sourceStatus !== 'unknown' && <span className="gev-credit">Source: {card.sourceStatus}</span>}
        </>
      ) : (
        card.layerId && <span>{card.layerId}</span>
      )}
    </div>
  )
}

/** A camera selected on the globe, with the terms and credit JARVIS holds for it from the list it offered. */
function withPolicy(sel: GevCard, listed: GevCard[]): GevCard {
  const l = listed.find((c) => c.id === sel.id)
  return l && sel.kind === 'camera' ? { ...sel, cameraKind: l.cameraKind, terms: l.terms, creditLine: l.creditLine } : sel
}

function Details({ say, note }: { say: (t: string) => void; note: string }) {
  const selection = useGev((s) => s.selection)
  const cameras = useGev((s) => s.cameras)
  const camerasNote = useGev((s) => s.camerasNote)
  const camera = useGev((s) => s.camera)
  const find = async () => {
    const { lat, lon } = lookAt(camera)
    if (lat === null || lon === null) return say('The globe has not reported where it is looking yet.')
    const r = await gevClient.cameras(lat, lon, 30)
    const n = r.observed?.cameras?.length ?? 0
    say(r.ok ? (n > 0 ? `${n} public camera${n === 1 ? '' : 's'} near here.` : 'No authorised public cameras near here.') : 'The camera layer did not answer.')
  }
  return (
    <div className="gev-details">
      <div className="gev-actions">
        <button type="button" className="gev-btn" onClick={() => void gevClient.zoom('in', 'medium')}>Zoom in</button>
        <button type="button" className="gev-btn" onClick={() => void gevClient.zoom('out', 'medium')}>Zoom out</button>
        <button type="button" className="gev-btn" onClick={() => void gevClient.home()}>Home view</button>
        <button type="button" className="gev-btn" onClick={() => void gevClient.describe().then((r) => say(describeLine(r)))}>What am I looking at?</button>
        <button type="button" className="gev-btn" onClick={() => void find()}>Cameras here</button>
      </div>
      {note && <p className="gev-note-line" role="status">{note}</p>}
      {selection && (selection.kind !== 'camera' || selection.terms) && <Card card={withPolicy(selection, cameras)} />}
      {cameras.length > 0 && (
        <ul className="gev-list" aria-label="Cameras">
          {cameras.map((c, i) => (
            <li key={c.id}>
              <button type="button" className="gev-btn gev-row" aria-pressed={selection?.id === c.id} onClick={() => void gevClient.selectCamera(c.id)}>
                <span>{i + 1}. {c.name}</span>
                <span className="gev-credit">{feedWords(c)}{c.creditLine ? ` · ${c.creditLine}` : ''}</span>
              </button>
            </li>
          ))}
          {camerasNote && <li className="gev-credit">{camerasNote}</li>}
        </ul>
      )}
    </div>
  )
}

function Panel() {
  const [note, setNote] = useState('')
  return (
    <aside className="gev-panel" aria-label="Globe controls">
      <SearchBox say={setNote} />
      <h3 className="gev-h">Layers</h3>
      <Layers say={setNote} />
      <h3 className="gev-h">Details</h3>
      <Details say={setNote} note={note} />
      <p className="gev-foot">Globe by God’s Eye View (MIT). Imagery from Esri and Cesium; the credits stay on the map.</p>
    </aside>
  )
}

export function GlobeArea() {
  const slot = useRef<HTMLDivElement | null>(null)
  const phase = useGev((s) => s.phase)
  const camera = useGev((s) => s.camera)
  const reason = useGev((s) => s.reason)
  const collapsed = useGev((s) => s.collapsed)
  const go = useNav((s) => s.go)
  const apply: Apply = (r) => useGev.getState().set(r)
  const open = () => void gevClient.open().then(apply)
  useSlotLayout(slot)
  useEffect(() => {
    const off = gevClient.onState(apply)
    open()
    return off
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  const close = () => {
    void gevClient.close().then(apply)
    go('home')
  }
  return (
    <section className="gev" aria-label="God’s Eye">
      <div className="gev-bar">
        <StatusLine camera={camera} />
        <button type="button" className="gev-btn" aria-expanded={!collapsed} onClick={() => useGev.getState().setCollapsed(!collapsed)}>
          {collapsed ? 'Show panel' : 'Hide panel'}
        </button>
        <button type="button" className="gev-btn" onClick={() => void gevClient.reload().then(apply)}>
          Reload
        </button>
        <button type="button" className="gev-btn" onClick={close}>
          Close
        </button>
      </div>
      <div className="gev-main">
        <div className="gev-slot" ref={slot}>
          <Note phase={phase} reason={reason} retry={open} />
        </div>
        {!collapsed && <Panel />}
      </div>
    </section>
  )
}
