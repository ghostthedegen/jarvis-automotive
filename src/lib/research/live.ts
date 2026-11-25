import { sendFrame, watchResearch } from '../bridge'
import { useResearch } from '../../researchStore'
import { createResearchClient } from './client'
import { parseBridgeFrame } from './protocol'
import { createRuntime, type ResearchHooks } from './runtime'

/**
 * The one live research connection: the bridge socket, the store and whoever
 * wants to hear the milestones (App.tsx registers the hooks). Created on first
 * use; nothing here runs until the app asks.
 */

export const researchClient = createResearchClient((frame) => sendFrame(frame))

let hooks: ResearchHooks = {}
export function setResearchHooks(next: ResearchHooks) {
  hooks = next
}

export const researchRuntime = createRuntime({
  client: researchClient,
  dispatch: (e) => useResearch.getState().dispatch(e),
  getState: () => useResearch.getState(),
  hooks: () => hooks,
})

let attached = false
/** Listen for research frames on the bridge socket. Safe to call more than once. */
export function attachResearch() {
  if (attached) return
  attached = true
  watchResearch(
    (raw) => {
      const frame = parseBridgeFrame(raw)
      if (frame) researchRuntime.handleFrame(frame)
    },
    () => researchRuntime.reattach(),
  )
}
