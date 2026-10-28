/** Read a printed number without guessing which locale wrote it. */
export function parseNumber(raw: string): number | null {
  const s = raw.trim()
  if (/^[-+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''))
  if (/^[-+]?\d+,\d+$/.test(s)) return Number(s.replace(',', '.'))
  if (/^[-+]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return Number(s)
  return null
}

/** A number for display: no float noise, no invented precision. Derived
 *  figures (means, fits, percentages) use fewer significant digits than readings. */
export function fmt(n: number, digits = 6): string {
  if (!Number.isFinite(n)) return String(n)
  return String(Number(n.toPrecision(digits)))
}
