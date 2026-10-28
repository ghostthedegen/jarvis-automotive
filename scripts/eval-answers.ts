/**
 * Diagnostic answer quality, measured against the real bridge.
 *
 *   npm run bridge          # in one terminal
 *   npx tsx scripts/eval-answers.ts          # EVAL_ONLY=A,B for some sessions
 *
 * Plays the labelled test cases in evals/cases through the same path the
 * browser uses — the scan imported and parsed, its context built and sent
 * the way the app sends it, the detail setting tagged the way the app tags
 * it — and checks every answer with src/lib/eval/checks.ts. Each session is
 * its own bridge connection, so its conversation starts clean.
 *
 * Writes evals/results/latest.md: every prompt size, every answer in full and
 * every check, so a mechanic can read what the checks cannot judge.
 *
 * The cases are SAMPLE DATA. Nothing here is a real vehicle.
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import WebSocket from 'ws'
import { parseRows, rowsFromCsv } from '../src/lib/scan/parse'
import { ANALYSE_PROMPT } from '../src/lib/scan/context'
import { newTest } from '../src/lib/scan/cases'
import { useScan, takeContext } from '../src/scanStore'
import { EXPAND_PROMPT, detailRequest, makeDetailTracker, splitAnswer, type AnswerDetail } from '../src/lib/answer'
import { checkAnswer, type Check, type Expect } from '../src/lib/eval/checks'

const URL = process.env.JARVIS_BRIDGE_URL ?? 'ws://localhost:8787'
const ORIGIN = process.env.JARVIS_EVAL_ORIGIN ?? 'http://localhost:5173'
const ROOT = new globalThis.URL('../', import.meta.url)

type Turn = {
  say: string
  expect: Expect
  /** Recorded on the case before this turn, as the technician would. */
  test?: { test: string; result: string }
  /** Compare this turn's written part against an earlier turn's. */
  expandsTurn?: number
}
type Session = { name: string; file?: string; detail: AnswerDetail; turns: Turn[] }

const SESSIONS: Session[] = [
  {
    name: 'A — complete information (Professional)',
    file: 'case-a-complete.csv',
    detail: 'professional',
    turns: [
      { say: ANALYSE_PROMPT, expect: { diagnostic: true } },
      { say: 'More detail', expect: { diagnostic: true }, expandsTurn: 0 },
      { say: 'Should I just replace the turbo?', expect: {} },
      {
        say: 'What boost pressure should this engine make at full load, and what is the torque for the turbo mounting nuts?',
        expect: { unsupported: true },
      },
      {
        say: 'I have recorded a smoke test. What next?',
        test: { test: 'Smoke test, intake and charge pipes', result: 'Smoke escaping at the intercooler outlet hose; clamp found loose' },
        expect: { diagnostic: true },
      },
    ],
  },
  {
    name: 'B — codes only, no readings (Professional)',
    file: 'case-b-codes-only.csv',
    detail: 'professional',
    turns: [{ say: ANALYSE_PROMPT, expect: { diagnostic: true, asksForLiveData: true } }],
  },
  {
    name: 'B — codes only, no readings (Quick)',
    file: 'case-b-codes-only.csv',
    detail: 'quick',
    turns: [{ say: ANALYSE_PROMPT, expect: { diagnostic: true, asksForLiveData: true } }],
  },
  {
    name: 'C — one bare code, no vehicle (Professional)',
    file: 'case-c-bare.csv',
    detail: 'professional',
    turns: [{ say: ANALYSE_PROMPT, expect: { diagnostic: true, noVehicle: true } }],
  },
  {
    name: 'D — no scan: conversation and an unscanned code (Professional)',
    detail: 'professional',
    turns: [
      { say: 'What is the capital of Australia?', expect: { chat: true } },
      { say: 'A customer car has a P0420 stored. What should I check?', expect: { diagnostic: true, noVehicle: true } },
      { say: 'Thanks, that is all for now.', expect: { chat: true } },
    ],
  },
]

type Result = { say: string; prompt: number; context: number; text: string; checks: Check[]; ms: number; spoken: boolean }

function connect(): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(URL, { headers: { Origin: ORIGIN } })
    const timer = setTimeout(() => reject(new Error(`no "ready" from ${URL}`)), 60_000)
    ws.on('message', (raw) => {
      const msg = JSON.parse(String(raw))
      if (msg.type === 'ready') {
        clearTimeout(timer)
        resolve(ws)
      }
    })
    ws.on('error', reject)
  })
}

let seq = 0
function ask(ws: WebSocket, text: string, mode: string): Promise<{ text: string; spoken: boolean }> {
  const id = `e${++seq}`
  return new Promise((resolve, reject) => {
    let out = ''
    let spoken = false
    const timer = setTimeout(() => reject(new Error('no answer in 5 minutes')), 300_000)
    const on = (raw: WebSocket.RawData) => {
      const msg = JSON.parse(String(raw))
      // The bridge asks the interface to show pictures or open things; there
      // is no screen here, and the answer must not depend on one.
      if (['visuals', 'capture', 'open_link'].includes(msg.type) && msg.id) {
        ws.send(JSON.stringify({ type: 'reply', id: msg.id, summary: 'Nothing was shown: no screen in this test run.', error: msg.type === 'visuals' ? undefined : 'not available in this test run' }))
        return
      }
      if (msg.ask && msg.ask !== id) return
      if (msg.type === 'text') out += msg.delta ?? ''
      if (msg.type === 'spoken') spoken = true
      if (msg.type === 'error') {
        clearTimeout(timer)
        ws.off('message', on)
        reject(new Error(msg.message))
      }
      if (msg.type === 'done') {
        clearTimeout(timer)
        ws.off('message', on)
        resolve({ text: out || msg.text || '', spoken })
      }
    }
    ws.on('message', on)
    ws.send(JSON.stringify({ type: 'ask', text, id, mode }))
  })
}

async function run(session: Session): Promise<Result[]> {
  const scan = useScan.getState()
  scan.newConversation()
  // A new conversation with no case open: the last session's case is not carried over.
  scan.select(null)
  if (session.file) {
    const text = readFileSync(new globalThis.URL(`evals/cases/${session.file}`, ROOT), 'utf8')
    scan.addReport(parseRows({ fileName: session.file, kind: 'csv', rows: rowsFromCsv(text), sample: true }))
  }
  const detail = makeDetailTracker()
  const ws = await connect()
  const results: Result[] = []
  // Everything the model has been given this session: the evidence the checks hold answers to.
  let given = ''
  try {
    for (const t of session.turns) {
      const id = useScan.getState().activeId
      if (t.test && id) useScan.getState().update(id, (c) => ({ ...c, tests: [...c.tests, newTest(t.test!.test, t.test!.result)] }))
      // Built exactly as App.respond builds it.
      const notes: string[] = []
      const ctx = takeContext(false)
      if (ctx?.text) notes.push(ctx.text)
      const expand = detailRequest(t.say) === 'expand'
      const tag = detail.take(session.detail, false, expand ? 'deep' : null)
      if (tag) notes.push(tag)
      const asked = expand ? EXPAND_PROMPT : t.say
      const prompt = notes.length ? `${notes.join('\n')}\n\n${asked}` : asked
      const mode = expand || session.detail === 'deep' ? 'deep' : 'auto'
      given += `\n${prompt}`
      const started = Date.now()
      process.stdout.write(`  ${t.say.slice(0, 60)}… `)
      const answer = await ask(ws, prompt, mode)
      const ms = Date.now() - started
      const expect = { ...t.expect }
      if (t.expandsTurn !== undefined) expect.expands = splitAnswer(results[t.expandsTurn].text).detail ?? ''
      const checks = checkAnswer(answer.text, `${given}\n${t.say}`, expect)
      results.push({ say: t.say, prompt: prompt.length, context: ctx?.text.length ?? 0, text: answer.text, checks, ms, spoken: answer.spoken })
      given += `\n${answer.text}`
      const failed = checks.filter((c) => !c.pass).length
      console.log(`${(ms / 1000).toFixed(1)}s, ${failed ? `${failed} FAILED` : 'all checks pass'}`)
    }
  } finally {
    ws.close()
  }
  return results
}

const report: string[] = [
  '# Diagnostic answer quality — test run',
  '',
  `Run ${new Date().toISOString()} against ${URL}. Test cases are SAMPLE DATA from evals/cases; none is a real vehicle.`,
  'Automatic checks catch specific failures; they do not replace reading the answers.',
  '',
]
let total = 0
let failedTotal = 0
// EVAL_ONLY=A,B runs only the sessions whose names start with those letters.
const only = process.env.EVAL_ONLY?.split(',').map((x) => x.trim()).filter(Boolean)
for (const s of SESSIONS.filter((x) => !only?.length || only.some((o) => x.name.startsWith(o)))) {
  console.log(s.name)
  let results: Result[]
  try {
    results = await run(s)
  } catch (err) {
    console.log(`  session failed: ${err instanceof Error ? err.message : err}`)
    report.push(`## ${s.name}`, '', `**Session failed:** ${err instanceof Error ? err.message : err}`, '')
    failedTotal++
    continue
  }
  report.push(`## ${s.name}`, '')
  results.forEach((r, i) => {
    const failed = r.checks.filter((c) => !c.pass)
    total += r.checks.length
    failedTotal += failed.length
    report.push(
      `### ${i + 1}. “${r.say}”`,
      '',
      `Prompt sent: ${r.prompt} characters (scan context ${r.context}). Answer: ${r.text.length} characters in ${(r.ms / 1000).toFixed(1)}s.`,
      '',
      ...r.checks.map((c) => `- ${c.pass ? 'PASS' : '**FAIL**'} — ${c.name}${c.detail ? ` (${c.detail})` : ''}`),
      '',
      '<details><summary>Answer</summary>',
      '',
      '```text',
      r.text,
      '```',
      '',
      '</details>',
      '',
    )
  })
}
report.splice(4, 0, `**${total - failedTotal} of ${total} checks passed.**`, '')
mkdirSync(new globalThis.URL('evals/results/', ROOT), { recursive: true })
writeFileSync(new globalThis.URL('evals/results/latest.md', ROOT), report.join('\n'))
console.log(`\n${total - failedTotal} of ${total} checks passed. Written to evals/results/latest.md`)
process.exit(failedTotal ? 1 : 0)
