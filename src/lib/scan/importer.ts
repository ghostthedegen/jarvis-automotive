import { parseRows, rowsFromCsv } from './parse'
import { linesFromPieces, type TextPiece } from './pdfLines'
import { checkFile, decodeText, ImportError, MAX_PDF_PAGES } from './validate'
import type { Row, ScanReport } from './types'

/**
 * A file in, a ScanReport out — or an ImportError that says why not.
 *
 * Runs entirely in the browser. The file is never uploaded anywhere: it is
 * read here, and only the extracted (and later, redacted) values ever leave
 * this machine, when the mechanic asks JARVIS about them.
 */

/** pdf.js is large and only needed when a PDF is opened, so it loads then. */
async function pdfRows(bytes: Uint8Array): Promise<Row[]> {
  const pdfjs = await import('pdfjs-dist')
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = worker

  // A copy: pdf.js transfers the buffer to its worker.
  const task = pdfjs.getDocument({ data: bytes.slice() })
  let doc
  try {
    doc = await task.promise
  } catch (err) {
    const name = (err as Error)?.name
    if (name === 'PasswordException') throw new ImportError('This PDF is password-protected. Export it again without a password.')
    if (name === 'InvalidPDFException') throw new ImportError('This PDF is damaged or incomplete and could not be opened.')
    throw new ImportError(`The PDF could not be opened: ${(err as Error)?.message ?? err}`)
  }

  try {
    if (doc.numPages > MAX_PDF_PAGES) {
      throw new ImportError(`This PDF has ${doc.numPages} pages; reports over ${MAX_PDF_PAGES} pages are not imported.`)
    }
    const rows: Row[] = []
    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p)
      const content = await page.getTextContent()
      rows.push(...linesFromPieces(content.items as TextPiece[], p))
    }
    if (!rows.length) {
      throw new ImportError(
        'This PDF has no text in it — it is probably a scan or a photo. Text recognition is not supported yet; ' +
          'export the report from the XTOOL as PDF or CSV instead.',
      )
    }
    return rows
  } finally {
    void task.destroy()
  }
}

export async function importBytes(name: string, bytes: Uint8Array, opts: { sample?: boolean } = {}): Promise<ScanReport> {
  const check = checkFile(name, bytes.length, bytes.slice(0, 4096))
  if (!check.ok) throw new ImportError(check.error)

  const rows = check.kind === 'pdf' ? await pdfRows(bytes) : rowsFromCsv(decodeText(bytes))
  const report = parseRows({ fileName: name, kind: check.kind, rows, sample: opts.sample })

  // A file we opened but could read nothing useful from is a failed import,
  // not an empty case — saving it would put a blank vehicle in the history.
  if (!report.dtcs.length && !report.measurements.length && !report.clearSystems.length && !report.vehicle.vin) {
    throw new ImportError(
      `No fault codes, readings or vehicle details could be found in "${name}". ` +
        'If this is an XTOOL export, keep the file — its layout may need adding.',
    )
  }
  return report
}

export async function importFile(file: File): Promise<ScanReport> {
  return importBytes(file.name, new Uint8Array(await file.arrayBuffer()))
}

/** The labelled sample reports shipped in public/samples. */
export const SAMPLES = [
  { file: 'xtool-ip919-sample-report.pdf', label: 'Sample PDF report' },
  { file: 'xtool-ip919-sample-livedata.csv', label: 'Sample CSV live data' },
  { file: 'ford-focus-livedata-test.csv', label: 'Sample Ford Focus live data' },
] as const

export async function importSample(file: string): Promise<ScanReport> {
  const res = await fetch(`${import.meta.env.BASE_URL}samples/${file}`)
  if (!res.ok) throw new ImportError(`The sample "${file}" could not be loaded (${res.status}).`)
  return importBytes(file, new Uint8Array(await res.arrayBuffer()), { sample: true })
}

export { ImportError }
