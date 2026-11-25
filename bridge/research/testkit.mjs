/** Helpers for research tests: a fake socket, a rig around createResearch, and a way to wait for a job. Not a test file. */
import { createResearch } from './index.mjs'
import { createFakeModel } from './fake-model.mjs'
import { isRunning } from './jobs.mjs'
import { setLogSink } from './log.mjs'

// Research tests make no noise; log.test.mjs installs its own sink.
setLogSink(() => {})

export function fakeSocket() {
  const frames = []
  return { readyState: 1, frames, send: (raw) => frames.push(JSON.parse(raw)) }
}

export const tick = () => new Promise((r) => setImmediate(r))

export async function until(check, limit = 400) {
  for (let i = 0; i < limit; i++) {
    if (check()) return
    await tick()
  }
  throw new Error('condition not reached')
}

export function rig({ modelOptions = {}, env = { JARVIS_RESEARCH: 'fake' }, provider = null, model = undefined, limits, keyed = true } = {}) {
  const socket = fakeSocket()
  const fake = model ?? createFakeModel(modelOptions)
  const research = createResearch({ env, provider, model: fake, clients: () => [socket], progressIntervalMs: 0, limits, keyed })
  const send = (msg, bytes) => research.handle(socket, msg, bytes ?? JSON.stringify(msg).length)
  const last = (type) => [...socket.frames].reverse().find((f) => f.type === type)
  const create = async (topic = 'Zorblax-9 hover-bikes', reqId = 'r1') => {
    send({ type: 'research.create', reqId, topic })
    await tick()
    return last('research.created')
  }
  const finished = (jobId) => until(() => !isRunning(research.jobs.get(jobId)))
  const run = async (topic) => {
    const created = await create(topic)
    await finished(created.jobId)
    return research.jobs.get(created.jobId)
  }
  return { research, socket, fake, send, last, create, run, finished, jobs: research.jobs }
}
