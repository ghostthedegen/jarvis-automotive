import type { Dtc, ScanCase } from './types'

/**
 * The customer's version of the case: a draft for the technician to edit.
 *
 * Written from the case by template rather than by the model, on purpose. It
 * is the one document that leaves the workshop with the business's name on
 * it, so every sentence in it has to be traceable to something in the case:
 * a code the scanner reported, a finding the technician confirmed with the
 * evidence they recorded. Codes are described as what they are — the car
 * reporting a problem in an area — and nothing is called faulty unless the
 * technician confirmed it.
 *
 * Kept local. It contains the customer's registration, and it is never sent
 * to an AI service.
 */

const STATUS_PLAIN: Record<Dtc['status'], string> = {
  current: 'active at the time of the scan',
  pending: 'detected once, not yet confirmed by the vehicle',
  stored: 'stored in the vehicle’s memory',
  history: 'recorded from an earlier occurrence',
  permanent: 'stored, and will remain until the vehicle confirms a repair',
  intermittent: 'comes and goes',
  unknown: 'status not stated by the scanner',
}

export function customerReport(c: ScanCase, workshop = '[Workshop name]'): string {
  const r = c.report
  const v = r.vehicle
  const L: string[] = []
  L.push('VEHICLE DIAGNOSTIC REPORT — DRAFT')
  L.push('Review and edit before sending. Nothing below has been sent to the customer.')
  if (r.sample) L.push('SAMPLE DATA — this report is built from sample data, not a real vehicle.')
  L.push('')
  const car = [v.make, v.model, v.year && `(${v.year})`].filter(Boolean).join(' ') || 'Vehicle details not recorded'
  L.push(`Vehicle: ${car}`)
  if (r.customer.registration) L.push(`Registration: ${r.customer.registration}`)
  if (v.mileage) L.push(`Mileage at scan: ${v.mileage}`)
  if (v.testDate) L.push(`Scan date: ${v.testDate}`)
  L.push(`Prepared by: ${workshop}`)
  L.push('')

  L.push('WHAT WE CHECKED')
  L.push(
    'We connected a diagnostic scanner and read the fault memory of the vehicle’s control units' +
      (r.measurements.length ? ', together with live readings from its sensors.' : '.'),
  )
  L.push('')

  L.push('WHAT THE SCANNER REPORTED')
  if (r.dtcs.length) {
    L.push(
      'A fault code means a control unit noticed something outside its expected range. It points us to an area to ' +
        'test; on its own it does not identify a failed part.',
    )
    for (const d of r.dtcs) {
      L.push(`• ${d.code} — ${d.description || 'description not given by the scanner'} (${STATUS_PLAIN[d.status]}).`)
    }
  } else {
    L.push('• No fault codes were reported.')
  }
  if (r.clearSystems.length) {
    L.push(`• Systems reporting no faults: ${r.clearSystems.map((s) => s.module).join(', ')}.`)
  }
  L.push('')

  const confirmed = c.findings.filter((f) => f.status === 'confirmed' && f.evidence.trim())
  const suspected = c.findings.filter((f) => f.status === 'suspected')
  const ruledOut = c.findings.filter((f) => f.status === 'ruled-out')

  L.push('WHAT WE FOUND')
  if (confirmed.length) {
    for (const f of confirmed) L.push(`• Confirmed by testing: ${f.title}. ${f.evidence.trim()}`)
  } else {
    L.push('• No fault has been confirmed by testing yet.')
  }
  if (suspected.length) L.push(`• Still being investigated: ${suspected.map((f) => f.title).join('; ')}.`)
  if (ruledOut.length) L.push(`• Checked and ruled out: ${ruledOut.map((f) => f.title).join('; ')}.`)
  L.push('')

  L.push('RECOMMENDED NEXT STEPS')
  L.push(
    confirmed.length
      ? '[Technician: describe the recommended repair and costs.]'
      : '[Technician: describe the further testing needed before a repair can be recommended.]',
  )
  return L.join('\n')
}
