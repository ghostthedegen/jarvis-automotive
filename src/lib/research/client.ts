import { CLIENT_TYPES, type BridgeFrame, type ClientFrame } from './protocol'
import { vetTopic } from './privacy'
import type { RejectCode } from './types'

/**
 * The renderer's side of research: builds the six frames the bridge accepts
 * and nothing else. `send` is the bridge socket's sendFrame; here it is a
 * parameter so tests (and the demo) can supply their own.
 */

export type Send = (frame: ClientFrame) => Promise<boolean>

export type Created = { ok: true; reqId: string; topic: string } | { ok: false; code: RejectCode | 'offline' }

let seq = 0
export const newReqId = (): string => `r${Date.now().toString(36)}-${(++seq).toString(36)}`

/** The frames this client may send, for the test that checks the allow-list. */
export const SENDABLE = CLIENT_TYPES

export function createResearchClient(send: Send, makeReqId: () => string = newReqId) {
  return {
    /** Local checks first: a private or unusable topic is refused here and never sent. */
    async create(rawTopic: string, accepted: (reqId: string, topic: string) => void = () => {}): Promise<Created> {
      const verdict = vetTopic(rawTopic)
      if (!verdict.ok) return { ok: false, code: verdict.code }
      const reqId = makeReqId()
      // Told before it is sent, so the answer can never arrive ahead of the state that expects it.
      accepted(reqId, verdict.topic)
      const sent = await send({ type: 'research.create', reqId, topic: verdict.topic })
      return sent ? { ok: true, reqId, topic: verdict.topic } : { ok: false, code: 'offline' }
    },
    cancel: (jobId: string) => send({ type: 'research.cancel', jobId }),
    retry: (jobId: string, sectionId: string) => send({ type: 'research.retry', jobId, sectionId }),
    get: (jobId: string) => send({ type: 'research.get', jobId }),
    status: () => send({ type: 'research.status' }),
    dismiss: (jobId: string) => send({ type: 'research.dismiss', jobId }),
  }
}

export type ResearchClient = ReturnType<typeof createResearchClient>
export type { BridgeFrame }
