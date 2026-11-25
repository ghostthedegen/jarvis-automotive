import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createWalker, type Walk, type WalkStep } from './walkthrough'

const STEPS: WalkStep[] = [
  { blockId: 'b1', item: null, text: 'One.' },
  { blockId: 'b2', item: null, text: 'Two.' },
]

function make(voice: boolean) {
  const seen: (Walk | null)[] = []
  const said: string[] = []
  const walker = createWalker({
    speak: (text) => {
      said.push(text)
      return { done: Promise.resolve(), cancel: () => {} }
    },
    voice: () => voice,
    onChange: (w) => seen.push(w),
    onEnd: () => {},
    onRelease: () => {},
  })
  return { walker, seen, said }
}

test('startSteps walks steps made elsewhere, under the id it is given', () => {
  const { walker, seen } = make(false)
  assert.equal(walker.startSteps('research-1', STEPS), true)
  const first = seen.at(-1)!
  assert.equal(first.resultId, 'research-1')
  assert.equal(first.steps[first.index].blockId, 'b1')
  walker.next()
  assert.equal(walker.state()!.steps[walker.state()!.index].blockId, 'b2')
  walker.previous()
  assert.equal(walker.state()!.index, 0)
})

test('startSteps speaks each step in turn when voice is on', async () => {
  const { walker, said } = make(true)
  walker.startSteps('research-1', STEPS)
  await new Promise((r) => setTimeout(r, 10))
  assert.deepEqual(said, ['One.', 'Two.'])
})

test('startSteps with nothing to walk returns false and leaves no walk', () => {
  const { walker } = make(false)
  assert.equal(walker.startSteps('x', []), false)
  assert.equal(walker.state(), null)
})
