import type { Row } from './types'

/**
 * Rebuilding lines and columns from a PDF's text.
 *
 * A PDF has no lines, only pieces of text placed at coordinates. A report
 * table survives as pieces that share a baseline, with wide gaps where the
 * columns were — so pieces are grouped by height into lines, and a gap wider
 * than about a character starts a new cell. That keeps "Coolant temperature",
 * "88" and "°C" apart, which is the difference between a reading with a unit
 * and a sentence.
 *
 * Pure, and typed against the slice of pdf.js's output it uses, so the tests
 * can feed it pdf.js's Node build and the browser its own.
 */

export type TextPiece = {
  str: string
  /** pdf.js transform: [a, b, c, d, x, y]. */
  transform: number[]
  width: number
  height: number
}

/** Pieces whose baselines are this close (in points) are one line. */
const SAME_LINE = 2.5

export function linesFromPieces(pieces: TextPiece[], page: number): Row[] {
  const usable = pieces.filter((p) => p.str && p.str.trim() && Array.isArray(p.transform))
  type Line = { y: number; items: TextPiece[] }
  const lines: Line[] = []
  for (const p of usable) {
    const y = p.transform[5]
    const line = lines.find((l) => Math.abs(l.y - y) <= SAME_LINE)
    if (line) line.items.push(p)
    else lines.push({ y, items: [p] })
  }
  // PDF y runs upwards: the top of the page is the largest y.
  lines.sort((a, b) => b.y - a.y)

  return lines.map((l, i) => {
    const items = l.items.sort((a, b) => a.transform[4] - b.transform[4])
    const cells: string[] = []
    let end = -Infinity
    for (const it of items) {
      const x = it.transform[4]
      const size = Math.abs(it.height || it.transform[3] || 10)
      if (cells.length && x - end <= size * 0.9) {
        // Same cell: keep a space where the gap was a word break.
        const gap = x - end
        cells[cells.length - 1] += (gap > size * 0.15 && !/\s$/.test(cells[cells.length - 1]) ? ' ' : '') + it.str
      } else {
        cells.push(it.str)
      }
      end = x + (it.width || it.str.length * size * 0.5)
    }
    return { page, line: i + 1, cells: cells.map((c) => c.trim()).filter(Boolean) }
  })
}
