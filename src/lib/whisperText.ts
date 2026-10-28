/**
 * What Whisper says that nobody said.
 *
 * Whisper was trained on subtitles, and on near-silence or a clipped noise it
 * writes the captions it saw most often: "Thank you.", "[BLANK_AUDIO]",
 * "(upbeat music)". The voice-activity detector keeps most silence away from
 * it, but a cough or a door is still a segment. Passed through, "Thank you."
 * lands in the conversation as a question, so the familiar phantoms are
 * dropped here and only when they are the whole transcript — the same words
 * inside a real sentence are left alone. The cost is that a user who says
 * only "thank you" is not heard, which is the cheaper mistake.
 */

const PHANTOMS = new Set([
  'you',
  'thank you',
  'thanks',
  'thank you very much',
  'thanks for watching',
  'thank you for watching',
])

export function cleanTranscript(raw: string): string {
  const text = raw
    // Sound annotations: [BLANK_AUDIO], (music), *coughs*, ♪.
    .replace(/\[[^\]]*\]|\([^)]*\)|\*[^*]*\*|[♪♫]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const bare = text.toLowerCase().replace(/[^a-z' ]+/g, '').trim()
  if (!bare || PHANTOMS.has(bare)) return ''
  return text
}
