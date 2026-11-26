import { createRoot } from 'react-dom/client'
import './index.css'
import './plain.css'
import './ui/research/research.css'
import './ui/gev.css'
import App from './App.tsx'
import { startUnsavedReporting } from './unsaved'
import { loadGevCapabilities } from './gevStore'

// Deliberately no StrictMode: its double-invoked effects would open the
// microphone and arm the wake-word engine twice, and the second subscription
// steals the audio stream from the first.
startUnsavedReporting()
void loadGevCapabilities()

// Development only (never in a packaged build): the stores, for driving the
// interface from the console and from the screenshot checks.
if (import.meta.env.DEV) {
  void Promise.all([import('./assistantStore'), import('./navStore'), import('./garageStore'), import('./scanStore'), import('./lib/assistant/coreQuality'), import('./store')]).then(
    ([a, n, g, s, q, m]) => {
      ;(window as unknown as Record<string, unknown>).__stores = { assistant: a.useAssistant, nav: n.useNav, garage: g.useGarage, scan: s.useScan, perf: q.corePerf, app: m.useStore }
    },
  )
}
createRoot(document.getElementById('root')!).render(<App />)
