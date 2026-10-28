import { createSdkMcpServer, tool } from '@anthropic-ai/claude-agent-sdk'
import { z } from 'zod'

/**
 * `show_visuals` — the pictures beside an automotive answer.
 *
 * Claude does not pick images or write URLs. It says, in structured fields,
 * which components the mechanic should be looking at and how sure it is; the
 * browser matches that against the image registry (src/lib/visuals/), decides
 * honestly what each picture is, puts them beside the answer, and reports back
 * what was actually shown. That report is the tool result, so the spoken
 * answer can be held to the screen: a generic illustration comes back
 * described as generic, and a component with no picture comes back as "not
 * shown" rather than being talked about as if it were there.
 *
 * Validation happens twice on purpose. The schema here is loose — a year as a
 * string or an unknown visual type should cost a field, not the call — and the
 * browser re-parses everything strictly before using it, because model output
 * is untrusted wherever it lands.
 */

const loose = (schema, note) => schema.optional().catch(undefined).describe(note)

const itemSchema = z.object({
  component: z
    .string()
    .describe('The component in plain words: "turbocharger", "EGR valve", "boost pressure sensor".'),
  visualType: loose(
    z.enum(['photo', 'diagram', 'illustration', 'any']),
    'What kind of picture would help. "any" when it does not matter.',
  ),
  relevance: loose(z.string(), 'One short clause: why the mechanic should look at this.'),
  searchTerms: loose(z.array(z.string()), 'Other names for the component, e.g. ["charge air cooler"].'),
  oemPartNumber: loose(
    z.string(),
    'ONLY a part number that appeared in a document or tool result in this conversation. Never one from memory.',
  ),
  applicability: loose(
    z.enum(['generic', 'vehicle_specific']),
    '"vehicle_specific" when the mechanic needs to see THIS vehicle\'s part; "generic" when any example explains it.',
  ),
  confidence: loose(
    z.enum(['high', 'medium', 'low']),
    'How sure you are this component is relevant to this fault on this vehicle.',
  ),
})

const schema = {
  topic: z.string().describe('What the answer is about, a few words: "P0299 underboost", "EGR valve".'),
  vehicle: loose(
    z.object({
      make: z.string().optional(),
      model: z.string().optional(),
      year: z.union([z.number(), z.string()]).optional(),
      engine: z.string().optional(),
    }),
    'Only what the user or a loaded scan stated. Leave out anything you would be guessing.',
  ),
  caseRef: loose(z.string(), 'The diagnostic case reference, if one has been given.'),
  items: z.array(itemSchema).describe('The components to show, most important first. At most four.'),
}

const DESCRIPTION = `Put pictures of the components you are discussing beside your answer.

Call it whenever you explain a fault code, a symptom or a component, or tell
the mechanic what to inspect — once per answer, with every component worth
seeing, most important first, at most four. Give the spoken answer first and
call this after it, so they are not waiting in silence while it is written;
once it returns, the turn is over. When the conversation moves on to
other components, call it again; the pictures follow the conversation.

You do not choose images. Name the components; the interface finds what it
has and labels it honestly. The result tells you exactly what was shown and
what each picture is. Hold anything you say about the pictures to it, now and
in later turns:
- A "generic" picture is an example of that kind of part, never the part
  fitted to their car. Do not say "here is your turbo".
- A component reported "NOT shown" has no picture. Do not describe one.
- Never mention this tool, the result or the labels aloud. They can see it.`

/**
 * @param {(kind: string, args: object, timeoutMs?: number) => Promise<any>} ask
 *   sends a request to the browser and resolves with its reply
 * @param {() => string | null} currentTurn - the ask id being answered, so a
 *   late call from an abandoned answer can be told apart from the live one
 */
export function visualsServer(ask, currentTurn) {
  return createSdkMcpServer({
    name: 'jarvis_auto',
    version: '1.0.0',
    instructions: 'Automotive visual evidence. Use `show_visuals` beside any explanation of a fault or component.',
    alwaysLoad: true,
    tools: [
      tool('show_visuals', DESCRIPTION, schema, async (args) => {
        try {
          const reply = await ask('visuals', { request: args, turn: currentTurn() }, 8_000)
          const text = typeof reply?.summary === 'string' ? reply.summary : null
          if (reply?.error || !text) throw new Error(reply?.error || 'no summary')
          return { content: [{ type: 'text', text }] }
        } catch (err) {
          console.warn('[jarvis] show_visuals:', err?.message ?? err)
          // Not an error result: the answer should carry on without pictures,
          // and an error invites the model to retry or to talk about the fault.
          return {
            content: [
              {
                type: 'text',
                text: 'No pictures were shown. Answer normally and do not refer to any image.',
              },
            ],
          }
        }
      }),
    ],
  })
}
