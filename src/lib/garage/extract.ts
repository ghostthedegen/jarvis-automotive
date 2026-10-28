import { linesFromPieces, type TextPiece } from '../scan/pdfLines'
import { parseReceipt, type Extraction } from './receipt'

/**
 * A receipt file in, its text and fields out — read on this computer.
 *
 * A PDF with a text layer is read directly (pdf.js), which is exact. A PDF
 * without one (a scan) has its pages drawn and recognised, and so does a
 * photo; recognition is Tesseract running in a worker from the app's own
 * files (scripts/vendor.mjs), so neither the receipt nor its text is sent
 * anywhere. Its output is marked as OCR, which keeps every value it produced
 * "uncertain" unless the receipt's own arithmetic confirms it.
 */

export const MAX_RECEIPT_BYTES = 15 * 1024 * 1024
const MAX_PAGES = 5
/** Fewer characters than this per page and the text layer is not the receipt. */
const THIN_TEXT = 40

export class ReceiptError extends Error {}

export type Kind = 'pdf' | 'jpeg' | 'png' | 'webp'

/** The file's real type, from its first bytes. */
export function sniff(bytes: Uint8Array): Kind | null {
  const b = bytes
  if (b[0] === 0x25 && b[1] === 0x50 && b[2] === 0x44 && b[3] === 0x46) return 'pdf'
  if (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'jpeg'
  if (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47) return 'png'
  if (b[0] === 0x52 && b[1] === 0x49 && b[2] === 0x46 && b[3] === 0x46 && b[8] === 0x57 && b[9] === 0x45) return 'webp'
  return null
}

type Progress = (stage: string) => void

async function loadPdf(bytes: Uint8Array) {
  const pdfjs = await import('pdfjs-dist')
  const worker = (await import('pdfjs-dist/build/pdf.worker.min.mjs?url')).default
  pdfjs.GlobalWorkerOptions.workerSrc = worker
  // Text and drawing only: pdf.js runs no document JavaScript outside its own
  // viewer, and XFA forms are left off.
  const task = pdfjs.getDocument({ data: bytes.slice(), enableXfa: false })
  try {
    return { task, doc: await task.promise }
  } catch (err) {
    void task.destroy()
    const name = (err as Error)?.name
    if (name === 'PasswordException') throw new ReceiptError('This PDF is password-protected. Save it again without a password.')
    throw new ReceiptError('This PDF is damaged and could not be opened.')
  }
}

let ocrWorker: Promise<import('tesseract.js').Worker> | null = null

function ocr() {
  ocrWorker ??= (async () => {
    const { createWorker, OEM } = await import('tesseract.js')
    const base = new URL('tesseract/', document.baseURI).href
    return createWorker('eng', OEM.LSTM_ONLY, {
      workerPath: `${base}worker.min.js`,
      corePath: `${base}core`,
      langPath: `${base}lang`,
      workerBlobURL: false,
      // Language data is read from the app's own files each time; nothing is
      // cached in the profile.
      cacheMethod: 'none',
      gzip: true,
    })
  })().catch((err) => {
    ocrWorker = null
    throw err
  })
  return ocrWorker
}

async function recognise(image: Blob | HTMLCanvasElement): Promise<string> {
  const w = await ocr()
  const { data } = await w.recognize(image)
  return data.text ?? ''
}

/**
 * @returns the extracted text and the fields read from it
 */
export async function extractReceipt(file: Blob, progress: Progress = () => {}): Promise<{ kind: Kind; text: string; extraction: Extraction; pages: number }> {
  if (file.size > MAX_RECEIPT_BYTES) throw new ReceiptError('The receipt is larger than 15 MB.')
  const bytes = new Uint8Array(await file.arrayBuffer())
  const kind = sniff(bytes)
  if (!kind) throw new ReceiptError('Receipts must be a PDF, JPEG, PNG or WebP file.')

  if (kind !== 'pdf') {
    progress('Recognising text in the photo…')
    let text: string
    try {
      text = await recognise(new Blob([bytes as BlobPart], { type: `image/${kind}` }))
    } catch {
      throw new ReceiptError('The photo could not be read. Try a sharper, well-lit photo taken straight on.')
    }
    return { kind, text, extraction: parseReceipt(text, 'ocr'), pages: 1 }
  }

  progress('Reading the PDF…')
  const { task, doc } = await loadPdf(bytes)
  try {
    const pages = Math.min(doc.numPages, MAX_PAGES)
    const lines: string[] = []
    for (let p = 1; p <= pages; p++) {
      const page = await doc.getPage(p)
      const content = await page.getTextContent()
      for (const row of linesFromPieces(content.items as TextPiece[], p)) lines.push(row.cells.join(' '))
    }
    const text = lines.join('\n')
    if (text.replace(/\s/g, '').length >= THIN_TEXT * pages) {
      return { kind, text, extraction: parseReceipt(text, 'pdf-text'), pages }
    }
    // A scan: draw each page and recognise it.
    const out: string[] = []
    for (let p = 1; p <= pages; p++) {
      progress(`Recognising text on page ${p} of ${pages}…`)
      const page = await doc.getPage(p)
      const viewport = page.getViewport({ scale: 2.2 })
      const canvas = document.createElement('canvas')
      canvas.width = Math.min(4000, Math.ceil(viewport.width))
      canvas.height = Math.min(6000, Math.ceil(viewport.height))
      await page.render({ canvas, viewport }).promise
      try {
        out.push(await recognise(canvas))
      } catch {
        throw new ReceiptError('The scanned receipt could not be read. Try a clearer scan or a photo.')
      }
    }
    const ocrText = out.join('\n')
    return { kind, text: ocrText, extraction: parseReceipt(ocrText, 'ocr'), pages }
  } finally {
    void task.destroy()
  }
}
