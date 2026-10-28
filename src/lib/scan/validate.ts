/**
 * Deciding whether a file is something we can read, before reading it.
 *
 * The extension is what the user sees and the first bytes are what the file
 * is; the two disagree more often than you would think (a CSV saved from
 * Excel as .xlsx and renamed, a photo of the screen saved as .pdf). Each
 * refusal says what to do instead, because "invalid file" on a workshop
 * laptop gets the same file tried again.
 */

export const MAX_BYTES = 20 * 1024 * 1024
export const MAX_PDF_PAGES = 60

export type FileCheck = { ok: true; kind: 'pdf' | 'csv' } | { ok: false; error: string }

export class ImportError extends Error {}

export function checkFile(name: string, size: number, head: Uint8Array): FileCheck {
  const ext = name.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? ''
  if (size === 0) return { ok: false, error: `"${name}" is empty.` }
  if (size > MAX_BYTES) {
    return { ok: false, error: `"${name}" is ${(size / 1048576).toFixed(1)} MB; the limit is ${MAX_BYTES / 1048576} MB.` }
  }

  const ascii = String.fromCharCode(...head.slice(0, 8))
  const isPdf = head.length >= 5 && String.fromCharCode(...head.slice(0, 1024)).includes('%PDF-')
  const isZip = ascii.startsWith('PK\u0003\u0004')
  const isImage =
    ascii.startsWith('ÿØÿ') || ascii.startsWith('\u0089PNG') || ascii.slice(4, 8) === 'ftyp'

  if (ext === 'pdf') {
    if (isPdf) return { ok: true, kind: 'pdf' }
    if (isImage) return { ok: false, error: `"${name}" is a photo, not a PDF. Export the report from the XTOOL as PDF or CSV instead.` }
    return { ok: false, error: `"${name}" is named .pdf but is not a PDF file.` }
  }
  if (ext === 'csv' || ext === 'txt' || ext === 'tsv') {
    if (isPdf) return { ok: false, error: `"${name}" is actually a PDF; rename it to .pdf and import it again.` }
    if (isZip) return { ok: false, error: `"${name}" is a spreadsheet workbook, not CSV. Save it as CSV and import that.` }
    // NUL bytes mean binary, unless it is UTF-16 text (which has a BOM).
    const utf16 = (head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff)
    if (!utf16 && head.slice(0, 4096).includes(0)) return { ok: false, error: `"${name}" is not a text file.` }
    return { ok: true, kind: 'csv' }
  }
  if (isZip && /^xls/.test(ext)) {
    return { ok: false, error: `"${name}" is an Excel workbook. Save it as CSV and import that.` }
  }
  if (isImage) {
    return { ok: false, error: `"${name}" is an image. Photos of the screen cannot be read yet — export the report as PDF or CSV.` }
  }
  return { ok: false, error: `"${name}" is not a PDF or CSV file.` }
}

/** CSV text in whatever encoding the tool wrote it: UTF-8, UTF-16, or Windows-1252. */
export function decodeText(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes)
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes)
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    // Not UTF-8: a degree sign from an older Windows export is the usual cause.
    return new TextDecoder('windows-1252').decode(bytes)
  }
}
