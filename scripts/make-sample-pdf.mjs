/**
 * Writes public/samples/xtool-ip919-sample-report.pdf: a labelled SAMPLE scan
 * report, laid out the way a scan tool's PDF export typically is, until a real
 * XTOOL IP919 Pro export is available to test against. Fictitious vehicle,
 * fictitious customer (an Ofcom drama number), no real data.
 *
 *   node scripts/make-sample-pdf.mjs
 *
 * A hand-written PDF on purpose: no dependency, and the text is real text with
 * real column positions, which is what an exported report has.
 */
import { writeFileSync } from 'node:fs'

const pages = [
  [
    [16, 50, ['XTOOL InPlus IP919 Pro - Diagnostic Report']],
    [10, 50, ['SAMPLE DATA - not a real vehicle. Report layout assumed until a real export is tested.']],
    null,
    [12, 50, ['Vehicle Information']],
    [10, 50, ['VIN: WBA0SAMPLE0000001', 'Make: BMW', 'Model: 320d (F30)'], [50, 250, 380]],
    [10, 50, ['Year: 2015', 'Engine: N47D20C 2.0 Diesel', 'Mileage: 98,450 mi'], [50, 250, 380]],
    [10, 50, ['Customer: Sample Customer', 'Phone: 07700 900123', 'Registration: AB15 CDE'], [50, 250, 380]],
    [10, 50, ['Software Version: V5.0.2', 'Test Time: 2026-10-20 09:42'], [50, 250]],
    null,
    [12, 50, ['System Scan']],
    [10, 50, ['Engine (DDE)', '2 faults'], [50, 300]],
    [10, 50, ['Transmission (EGS)', 'No fault'], [50, 300]],
    [10, 50, ['ABS / DSC', 'No fault'], [50, 300]],
    [10, 50, ['Airbag (ACSM)', 'No fault'], [50, 300]],
  ],
  [
    [12, 50, ['Fault Codes']],
    [10, 50, ['Engine Control Module (DDE)']],
    [10, 50, ['Code', 'Description', 'Status'], [50, 120, 470]],
    [10, 50, ['P0299', 'Turbocharger/Supercharger "A" Underboost Condition', 'Current'], [50, 120, 470]],
    [10, 50, ['P0401', 'Exhaust Gas Recirculation "A" Flow Insufficient Detected', 'Stored'], [50, 120, 470]],
    null,
    [12, 50, ['Live Data']],
    [10, 50, ['Name', 'Value', 'Unit', 'Range'], [50, 290, 360, 440]],
    [10, 50, ['Engine speed', '2450', 'rpm'], [50, 290, 360]],
    [10, 50, ['Boost pressure (actual)', '1420', 'hPa'], [50, 290, 360]],
    [10, 50, ['Boost pressure (specified)', '2050', 'hPa'], [50, 290, 360]],
    [10, 50, ['Coolant temperature', '88', '°C', '80-105'], [50, 290, 360, 440]],
    [10, 50, ['Battery voltage', '13.9', 'V', '12.0-14.8'], [50, 290, 360, 440]],
    [10, 50, ['Mass air flow', '412', 'mg/stroke'], [50, 290, 360]],
    [10, 50, ['EGR valve position', '5', '%'], [50, 290, 360]],
    [10, 50, ['Turbo actuator duty cycle', '92', '%', '5-95'], [50, 290, 360, 440]],
    [10, 50, ['Rail pressure', '1180', 'bar'], [50, 290, 360]],
  ],
]

const esc = (s) => s.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)')

function stream(lines) {
  let y = 790
  const ops = []
  for (const l of lines) {
    if (!l) { y -= 10; continue }
    const [size, x, cells, xs] = l
    cells.forEach((c, i) => {
      ops.push(`BT /F1 ${size} Tf ${xs ? xs[i] : x} ${y} Td (${esc(c)}) Tj ET`)
    })
    y -= size + 8
  }
  return ops.join('\n')
}

const objs = []
const add = (s) => { objs.push(s); return objs.length }
const font = add('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>')
const pagesId = objs.length + 1 + pages.length * 2
const kids = []
for (const p of pages) {
  const body = stream(p)
  const content = add(`<< /Length ${Buffer.byteLength(body, 'latin1')} >>\nstream\n${body}\nendstream`)
  kids.push(add(`<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 ${font} 0 R >> >> /Contents ${content} 0 R >>`))
}
add(`<< /Type /Pages /Kids [${kids.map((k) => `${k} 0 R`).join(' ')}] /Count ${kids.length} >>`)
const catalog = add(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`)
const info = add('<< /Title (SAMPLE XTOOL report - not a real vehicle) /Producer (jarvis scripts/make-sample-pdf.mjs) >>')

let out = '%PDF-1.4\n'
const offsets = []
objs.forEach((o, i) => {
  offsets.push(Buffer.byteLength(out, 'latin1'))
  out += `${i + 1} 0 obj\n${o}\nendobj\n`
})
const xref = Buffer.byteLength(out, 'latin1')
out += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n`
for (const o of offsets) out += `${String(o).padStart(10, '0')} 00000 n \n`
out += `trailer\n<< /Size ${objs.length + 1} /Root ${catalog} 0 R /Info ${info} 0 R >>\nstartxref\n${xref}\n%%EOF\n`

const path = new URL('../public/samples/xtool-ip919-sample-report.pdf', import.meta.url)
writeFileSync(path, Buffer.from(out, 'latin1'))
console.log('wrote', path.pathname)
