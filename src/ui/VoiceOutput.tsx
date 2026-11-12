import { useEffect, useState } from 'react'
import { diag, previewVoice, stopPreview, usingFallbackVoice } from '../lib/tts'

/**
 * Settings → JARVIS Voice. There is one voice, and this plays it. The preview
 * lines are fixed, so it can never read out anything private.
 */
export function VoiceOutput() {
  const [previewing, setPreviewing] = useState(false)

  useEffect(() => stopPreview, [])

  const toggle = async () => {
    if (previewing) {
      stopPreview()
      return
    }
    setPreviewing(true)
    await previewVoice()
    setPreviewing(false)
  }

  return (
    <div className="ax-tune-dev ax-update" data-testid="voice-output">
      <div className="ax-update-head">
        <h2 className="ax-h">JARVIS Voice</h2>
      </div>
      {usingFallbackVoice() && <small className="ax-update-line">The JARVIS voice could not start, so a Windows voice is speaking until JARVIS is restarted.</small>}
      {diag.nativeBroken && <small className="ax-update-line">Windows did not produce speech. Check that a Windows voice is installed.</small>}
      <div className="ax-voice-actions">
        <button type="button" className="ax-link" onClick={() => void toggle()}>
          {previewing ? 'Stop preview' : 'Preview JARVIS Voice'}
        </button>
      </div>
    </div>
  )
}
