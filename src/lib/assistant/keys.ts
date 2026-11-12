/**
 * Moving between result blocks with the keyboard: arrows step through them in
 * reading order, Home and End jump to the ends. Returns the index to focus,
 * or null when the key is not one of these.
 */
export function moveFocus(index: number, key: string, count: number): number | null {
  if (count <= 0) return null
  const i = Math.min(Math.max(index, 0), count - 1)
  switch (key) {
    case 'ArrowRight':
    case 'ArrowDown':
      return Math.min(count - 1, i + 1)
    case 'ArrowLeft':
    case 'ArrowUp':
      return Math.max(0, i - 1)
    case 'Home':
      return 0
    case 'End':
      return count - 1
    default:
      return null
  }
}
