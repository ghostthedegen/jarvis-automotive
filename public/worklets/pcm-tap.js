/**
 * The microphone's samples, as they arrive, for vad.ts.
 *
 * Runs on the audio thread. Batches the 128-sample render quanta into chunks
 * of about 40ms before posting, so the page gets ~25 messages a second rather
 * than ~375. The samples are only ever held in memory by the page: nothing
 * here or there writes them anywhere.
 */
class PcmTap extends AudioWorkletProcessor {
  constructor() {
    super()
    this.size = Math.max(512, Math.round(sampleRate * 0.04))
    this.buf = new Float32Array(this.size)
    this.fill = 0
  }

  process(inputs) {
    const ch = inputs[0] && inputs[0][0]
    if (ch) {
      let i = 0
      while (i < ch.length) {
        const n = Math.min(ch.length - i, this.size - this.fill)
        this.buf.set(ch.subarray(i, i + n), this.fill)
        this.fill += n
        i += n
        if (this.fill === this.size) {
          this.port.postMessage(this.buf, [this.buf.buffer])
          this.buf = new Float32Array(this.size)
          this.fill = 0
        }
      }
    }
    return true
  }
}

registerProcessor('jarvis-pcm-tap', PcmTap)
