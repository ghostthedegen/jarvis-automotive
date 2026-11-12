import { useEffect, useState, type FormEvent, type KeyboardEvent } from 'react'
import { useStore } from '../store'
import { activeCase, useScan } from '../scanStore'
import { useGarage, propose } from '../garageStore'
import { useNav } from '../navStore'
import { vehicleLabel, vehicles } from '../lib/scan/cases'
import { ANALYSE_PROMPT } from '../lib/scan/context'
import { isUkPlate } from '../lib/garage/plate'
import { desktop } from '../lib/desktop'
import { pickScanFile } from './ScanWorkspace'
import { Icon } from './Shell'

/**
 * Automotive's front page: find a customer or vehicle, the vehicle being
 * worked on, the tools, and recent work. Every figure is read from the
 * workspaces' own stores — the scan cases kept on this computer and the
 * Garage Records workbook — and every button opens the existing tool.
 */

/** Space and Enter are global talk keys (App.tsx): on a control here they press the control. */
const ownKeys = (e: KeyboardEvent) => {
  if ((e.key === ' ' || e.key === 'Enter') && (e.target as HTMLElement).closest('button')) e.stopPropagation()
}

const fmtDate = (t: number) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' })

export function AutomotiveOverview({ onAsk }: { onAsk: (q: string) => void }) {
  const go = useNav((s) => s.go)
  const up = useStore((s) => s.phase !== 'offline' && s.phase !== 'boot')
  const cases = useScan((s) => s.cases)
  const active = useScan(activeCase)
  const status = useGarage((s) => s.status)
  const loading = useGarage((s) => s.loading)
  const loadError = useGarage((s) => s.loadError)
  const [q, setQ] = useState('')
  const [searching, setSearching] = useState(false)
  const recent = vehicles(cases).slice(0, 5)
  const w = status?.active
  const records = !!desktop()

  // Reading the workbook's status is read-only: nothing is written by looking.
  useEffect(() => {
    if (up && records && !status) void useGarage.getState().refresh()
  }, [up, records, status])

  const search = async (e: FormEvent) => {
    e.preventDefault()
    const query = q.trim()
    if (!query) return
    setSearching(true)
    try {
      // A registration finds the vehicle; anything else a customer. The
      // matches open in Garage Records, which brings itself forward.
      await propose(isUkPlate(query) ? { type: 'find_vehicle', query } : { type: 'find_customer', query }, 'ui')
    } finally {
      setSearching(false)
    }
  }

  const openCase = (id: string, tab: 'findings' | 'live' | 'report' = 'findings') => {
    useScan.getState().select(id)
    go('automotive', { kind: 'scan', tab })
  }

  const actions: { icon: Parameters<typeof Icon>[0]['name']; title: string; sub: string; run: () => void; off?: string }[] = [
    {
      icon: 'chip',
      title: 'Diagnose vehicle',
      sub: active ? `Analyse ${vehicleLabel(active.report)}` : 'Import a scan first',
      run: () => (active ? onAsk(ANALYSE_PROMPT) : pickScanFile()),
    },
    { icon: 'report', title: 'Import scan', sub: 'XTOOL PDF or CSV', run: () => pickScanFile() },
    {
      icon: 'customers',
      title: 'Garage Records',
      sub: w ? `${w.counts.customer} customers · ${w.counts.vehicle} vehicles` : 'Customers, vehicles, receipts',
      run: () => go('automotive', { kind: 'records', tab: 'customers' }),
      off: records ? undefined : 'Garage Records needs the desktop app',
    },
    {
      icon: 'graph',
      title: 'Live Data',
      sub: active?.report.recordings?.length ? `${active.report.recordings.length} recording${active.report.recordings.length === 1 ? '' : 's'}` : 'From an imported CSV',
      run: () => go('automotive', { kind: 'scan', tab: 'live' }),
    },
    { icon: 'report', title: 'Reports', sub: active ? 'Report for the open scan' : 'Open a scan first', run: () => go('automotive', { kind: 'scan', tab: 'report' }) },
  ]

  return (
    <div className="ao" role="region" aria-label="Automotive overview" onKeyDown={ownKeys}>
      <form className="ao-search" onSubmit={search} role="search">
        <Icon name="customers" size={18} />
        <input
          className="ao-search-in"
          type="search"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          onKeyDown={(e) => (e.key === ' ' || e.key === 'Enter') && e.stopPropagation()}
          placeholder={w ? 'Find a customer, phone number or registration' : 'Open a workbook in Garage Records to search customers'}
          aria-label="Find a customer or vehicle"
          disabled={!w || searching}
        />
        <button type="submit" className="ao-btn" disabled={!w || !q.trim() || searching}>
          {searching ? 'Searching…' : 'Find'}
        </button>
      </form>

      <section className="ao-active" aria-label="Active vehicle">
        <h2 className="ao-h">Active vehicle</h2>
        {active ? (
          <div className="ao-active-body">
            <div className="ao-veh">
              <span className="ao-veh-name">
                {vehicleLabel(active.report)}
                {active.report.sample && <span className="ao-tag">Sample</span>}
              </span>
              <span className="ao-veh-sub">
                {active.report.dtcs.length ? `${active.report.dtcs.length} fault code${active.report.dtcs.length === 1 ? '' : 's'}: ${active.report.dtcs.slice(0, 4).map((d) => d.code).join(', ')}` : 'No fault codes in the scan'}
                {' · '}imported {fmtDate(active.report.importedAt)}
              </span>
            </div>
            <div className="ao-row">
              <button type="button" className="ao-btn" onClick={() => openCase(active.id, 'findings')}>
                Diagnostics
              </button>
              <button type="button" className="ao-btn" onClick={() => openCase(active.id, 'live')}>
                Live data
              </button>
              <button type="button" className="ao-btn" onClick={() => openCase(active.id, 'report')}>
                Report
              </button>
            </div>
          </div>
        ) : (
          <p className="ao-dim">No vehicle open. Import a scan, or choose one from recent work.</p>
        )}
      </section>

      <section className="ao-actions" aria-label="Tools">
        {actions.map((a) => (
          <button key={a.title} type="button" className="ao-action" disabled={!up || !!a.off} title={a.off} onClick={a.run}>
            <Icon name={a.icon} size={22} />
            <span className="ao-action-title">{a.title}</span>
            <span className="ao-action-sub">{a.off ?? a.sub}</span>
          </button>
        ))}
      </section>

      <section className="ao-recent" aria-label="Recent work">
        <div className="ao-head">
          <h2 className="ao-h">Recent work</h2>
          {cases.length > 0 && (
            <button type="button" className="ao-link" onClick={() => go('automotive', { kind: 'scan', tab: 'cases' })}>
              All scans
            </button>
          )}
        </div>
        {recent.length ? (
          <ul className="ao-list">
            {recent.map((v) => (
              <li key={v.key}>
                <button type="button" className={`ao-item ${v.latest.id === active?.id ? 'on' : ''}`} onClick={() => openCase(v.latest.id)}>
                  <span className="ao-item-name">
                    {v.label}
                    {v.sample && <span className="ao-tag">Sample</span>}
                  </span>
                  <span className="ao-item-sub">
                    {v.latest.report.dtcs.length ? v.latest.report.dtcs.slice(0, 3).map((d) => d.code).join(' · ') : 'No codes'}
                    {v.count > 1 ? ` · ${v.count} scans` : ''} · {fmtDate(v.latest.updatedAt)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : (
          <p className="ao-dim">Vehicles appear here once a scan is imported.</p>
        )}
      </section>

      <section className="ao-workbook" aria-label="Workbook">
        <h2 className="ao-h">Workbook</h2>
        <p className="ao-dim">
          {!records
            ? 'Garage Records needs the desktop app.'
            : w
              ? `${w.name}${w.writable ? '' : ' · read-only'} · ${w.counts.customer} customers, ${w.counts.vehicle} vehicles, ${w.counts.purchase} purchases`
              : loading
                ? 'Reading the workbook…'
                : loadError
                  ? `Not available · ${loadError}`
                  : 'No workbook open.'}
        </p>
      </section>
    </div>
  )
}
