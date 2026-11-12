/**
 * JARVIS local bridge.
 *
 * Runs the Claude Agent SDK — Claude Code as a library — and exposes one turn
 * of conversation over a WebSocket. The browser stays the face and the voice;
 * this process is the brain and the hands.
 *
 * Two things this buys over calling the Claude API from the browser:
 *   1. No API key. It authenticates exactly the way `claude` does, off your
 *      existing login, and bills to that same account.
 *   2. Every MCP server in your Claude Code config is available, including the
 *      local stdio ones a browser could never reach — higgsfield, elevenlabs,
 *      android, playwright, palmier-pro and the rest.
 *
 *   node bridge/server.mjs
 */

import { WebSocketServer } from 'ws'
import { selectProvider } from './providers/index.mjs'
import { DIAGNOSTIC_RULES } from './prompts.mjs'
import { displayServer } from './panels.mjs'
import { uiServer } from './ui.mjs'
import { chromeAvailable, chromeServer } from './chrome.mjs'
import { visionServer } from './vision.mjs'
import { visualsServer } from './visuals.mjs'
import { webServer, deniedService } from './web.mjs'
import { garageServer, handleGarageHttp } from './garage.mjs'
import { homedir, tmpdir } from 'node:os'
import { readFileSync, realpathSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { readFile, realpath, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve as resolvePath } from 'node:path'
import { openRemote, proxyError, vetTarget, PROXY_UA } from './net.mjs'
import { probeUrl, renderPage } from './page.mjs'
import { chooseProfile, profilesFrom, MODES } from './profiles.mjs'
import { makeSpeechGate } from './speech.mjs'
import { makeTurnGate } from './turns.mjs'

const PORT = Number(process.env.JARVIS_BRIDGE_PORT ?? 8787)

/**
 * The address to listen on. Unset keeps Node's default (every interface), as
 * before. The desktop app's supervisor sets 127.0.0.1: the origin check only
 * stops browser pages, and plain HTTP clients elsewhere on the LAN send no
 * Origin at all.
 */
const HOST = process.env.JARVIS_BRIDGE_HOST || undefined

/**
 * Run for exactly as long as whoever started us. The desktop app launches the
 * bridge through wsl.exe with stdin as a pipe; when the app quits, crashes or
 * is killed, the pipe closes and the bridge goes with it, so no orphan is left
 * holding the port for the next launch to trip over.
 */
if (process.env.JARVIS_EXIT_WITH_STDIN === '1') {
  process.stdin.on('end', () => {
    console.log('[jarvis] parent went away; stopping the bridge.')
    process.exit(0)
  })
  process.stdin.resume()
}

/**
 * What the desktop app hands over when it runs the bridge as its own utility
 * process (desktop/lib/bridge.cjs, 'embedded' mode): the AI credential and the
 * key the interface must present. Sent over the process port rather than the
 * environment, so neither appears in a process listing or reaches any child.
 * A bridge started by hand has no port and reads its environment instead.
 */
async function receiveSecrets() {
  const port = process.parentPort
  if (!port) return {}
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve({}), 5000)
    port.once('message', (event) => {
      clearTimeout(timer)
      const data = event?.data
      resolve(data && typeof data === 'object' ? data : {})
    })
  })
}
const SECRETS = await receiveSecrets()

/** The AI behind the bridge. See providers/index.mjs. */
const AI = selectProvider({ env: process.env, secrets: SECRETS.ai ?? null })
const DEV_PROVIDER = AI.name === 'claude-code'

/**
 * The key the interface must offer to open the agent socket, which is where
 * the AI usage is. The Origin check stops web pages; it cannot stop another
 * program on this PC, which can claim any Origin it likes. Per launch, made by
 * the desktop app and given only to its own window. Unset for `npm start`,
 * where the browser workflow has no way to learn one.
 */
const CLIENT_KEY = typeof SECRETS.clientKey === 'string' ? SECRETS.clientKey : process.env.JARVIS_CLIENT_KEY ?? ''
delete process.env.JARVIS_CLIENT_KEY
// Run by the desktop app, a missing key means the hand-over failed; serving
// an open socket instead would fail open. Exit, and let the app say so.
if (process.parentPort && !/^[A-Za-z0-9_-]{20,128}$/.test(CLIENT_KEY)) {
  console.error('[jarvis] the desktop app did not hand over a valid socket key; not starting.')
  process.exit(2)
}
const KEY_PROTOCOL = 'jarvis-key.'

function keyAccepted(header) {
  if (!CLIENT_KEY) return true
  const offered = String(header ?? '')
    .split(',')
    .map((s) => s.trim())
    .find((s) => s.startsWith(KEY_PROTOCOL))
  if (!offered) return false
  const a = Buffer.from(offered.slice(KEY_PROTOCOL.length))
  const b = Buffer.from(CLIENT_KEY)
  return a.length === b.length && timingSafeEqual(a, b)
}

/** Exit status the desktop supervisor reads as "the port is taken": not worth restarting. */
const EXIT_PORT_IN_USE = 78

/**
 * A crash here takes the whole assistant down mid-sentence, and most of what
 * can reject is out of our hands — a socket dying under a write, an upstream
 * fetch aborting. Log it and keep serving; the turn that failed will surface
 * its own error to the browser.
 */
process.on('unhandledRejection', (err) => {
  console.error('[jarvis] unhandled rejection:', err)
})

/**
 * Who is allowed to talk to this bridge.
 *
 * A WebSocket handshake is not subject to the same-origin policy: the browser
 * sends it on behalf of whatever page asked, no preflight stands in the way,
 * and the page reads every byte that comes back. Without a check here, any tab
 * the user happens to have open could open a socket to ws://localhost:8787,
 * drive the agent with every MCP server on this machine, and read back every
 * token and panel. The Origin header is the only thing that separates our own
 * dev server from someone else's page, so it is checked explicitly.
 *
 * A missing Origin means a non-browser client — curl, a script, a native app.
 * That is also exactly what local malware looks like, so it is refused on the
 * socket unless JARVIS_ALLOW_NO_ORIGIN=1 says otherwise.
 */
const EXTRA_ORIGINS = new Set(
  (process.env.JARVIS_ALLOWED_ORIGINS ?? '')
    .split(',')
    .map((s) => s.trim().replace(/\/+$/, ''))
    .filter(Boolean),
)
const ALLOW_NO_ORIGIN = process.env.JARVIS_ALLOW_NO_ORIGIN === '1'

const LOCAL_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]'])

/**
 * Vite takes the next free port when 5173 is busy and `vite preview` starts at
 * 4173, so the dev ranges are allowed rather than two exact numbers. Anything
 * else — including localhost on a port some other app is serving — has to be
 * named in JARVIS_ALLOWED_ORIGINS.
 */
const isDevPort = (port) =>
  (port >= 5173 && port <= 5199) || (port >= 4173 && port <= 4199)

/**
 * The desktop app (desktop/main.cjs) serves the interface from its own
 * privileged scheme. No web page can claim this origin — a browser only sends
 * the origin of the document actually making the request — so trusting it
 * opens nothing to the tabs this check exists to keep out.
 */
const DESKTOP_ORIGIN = 'app://jarvis'

function originAllowed(origin) {
  if (!origin) return ALLOW_NO_ORIGIN
  if (origin === DESKTOP_ORIGIN) return true
  if (EXTRA_ORIGINS.has(origin.replace(/\/+$/, ''))) return true
  let url
  try {
    url = new URL(origin)
  } catch {
    return false
  }
  if (url.protocol !== 'http:') return false
  if (!LOCAL_HOSTS.has(url.hostname)) return false
  return isDevPort(Number(url.port))
}

/**
 * Voice is a bad interface for a confirmation dialog: there is no window to
 * click and the model can't pause for one. So the bridge decides.
 *
 * Read-only and generative tools run freely. Anything that writes to disk,
 * runs a shell, or changes the world waits for JARVIS_ALLOW_WRITES=1. Start
 * without it, and turn it on once you trust what you're demoing.
 */
const ALLOW_WRITES = process.env.JARVIS_ALLOW_WRITES === '1'

/**
 * The orchestrator model. Override with JARVIS_MODEL to trade quality for pace
 * — claude-sonnet-5 is noticeably snappier on camera if Opus feels slow.
 */
const MODEL = process.env.JARVIS_MODEL ?? 'claude-opus-5'

/**
 * How hard the model thinks before answering.
 *
 * This was 'low', on the reasoning that a voice assistant is judged on latency
 * — and that is true right up until the answer is thin. Low effort scopes the
 * work tightly to what was literally asked: fewer tool calls, less
 * cross-referencing, no second look. On a model of this tier that is leaving
 * most of it on the table.
 *
 * 'medium' is the compromise worth having here. It reasons and reaches for
 * tools noticeably more than 'low' while still answering inside the window a
 * spoken conversation tolerates. Raise it to 'high' or 'xhigh' when quality
 * matters more than pace; drop back to 'low' when filming and every second of
 * dead air shows.
 */
const EFFORT = process.env.JARVIS_EFFORT ?? 'high'

/**
 * Fast and Deep Diagnostics. See profiles.mjs: deep is the model and effort
 * above, unchanged; fast is the same model at low effort. The browser says
 * which mode the user picked with every question, and JARVIS_MODE is only the
 * fallback for a client that does not.
 */
const PROFILES = profilesFrom(process.env, MODEL, EFFORT)
const DEFAULT_MODE = MODES.includes(process.env.JARVIS_MODE) ? process.env.JARVIS_MODE : 'auto'

/** Print every model event of a turn with its offset, for finding where a
 *  slow answer spent its time. The one-line summary per turn is always on. */
const TIMING_TRACE = process.env.JARVIS_TIMING_TRACE === '1'

/**
 * Whether Claude Code hides tool schemas behind ToolSearch until asked for.
 *
 * Deferral earns its keep with hundreds of MCP tools. Here it cost a whole
 * extra model round trip on every research question — measured at roughly
 * three seconds before WebSearch could even be called, because WebSearch was
 * one of the tools held back. Off by default; set JARVIS_TOOL_SEARCH=auto if
 * your MCP config is large enough that loading every schema up front costs
 * more than the round trip.
 */
const TOOL_SEARCH = process.env.JARVIS_TOOL_SEARCH ?? 'false'

/**
 * The connectors attached to your claude.ai account (Docs, Drive and the like).
 *
 * They are not in your Claude Code config, so nothing here chose them — they
 * arrive on their own, a turn after the session starts. That timing is the
 * expensive part: the tool list changes under a conversation that has already
 * been cached, and the second question re-writes the whole prompt cache,
 * measured at about twenty-five thousand tokens and a slower answer. Off by
 * default, like the filesystem settings; JARVIS_CLAUDEAI_CONNECTORS=1 brings
 * them back.
 */
const CLAUDEAI_CONNECTORS = process.env.JARVIS_CLAUDEAI_CONNECTORS === '1'

/**
 * Both spellings of every renamed built-in are listed on purpose. The SDK
 * presents several tools to the model under newer names — Task is Agent,
 * BashOutput is TaskOutput, KillShell is TaskStop, and the MCP resource tools
 * gained a "Tool" suffix — so a set holding only the old names never matches
 * and the tool falls through to the write branch, which is the opposite of
 * what these lists mean. Keep both until the old names are certainly gone.
 */
const READ_ONLY_BUILTINS = new Set([
  'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'TodoWrite',
  'Task', 'Agent', 'ToolSearch',
  'ListMcpResources', 'ListMcpResourcesTool',
  'ReadMcpResource', 'ReadMcpResourceTool',
  'BashOutput', 'TaskOutput',
])
const WRITE_BUILTINS = new Set([
  'Bash', 'Write', 'Edit', 'MultiEdit', 'NotebookEdit',
  'KillShell', 'TaskStop',
])

/**
 * The built-in tools JARVIS is actually given.
 *
 * Left to its default the SDK loads the whole Claude Code kit — fifty-odd
 * tools including cron jobs, worktrees, plan mode, notebooks, task lists and
 * push notifications. None of those mean anything to a voice assistant, most
 * would be refused by decideTool anyway, and every schema is input the model
 * reads on every call: a turn carried forty-seven thousand tokens with them
 * and twenty-one thousand without. So the list is named here, and the
 * write tools are only offered when writes are allowed — offering a tool that
 * is certain to be refused only invites a wasted call.
 */
const BUILTIN_TOOLS = [
  'Read', 'Glob', 'Grep', 'WebFetch', 'WebSearch', 'Task',
  ...(ALLOW_WRITES ? ['Bash', 'Write', 'Edit', 'TaskOutput', 'TaskStop'] : []),
]

/**
 * Every MCP server Claude Code has configured, read out of its own config.
 *
 * This does two jobs. The HUD wants the names while the boot animation plays,
 * and the agent doesn't emit its init message — and therefore its server
 * list — until the first user message flows through, which is far too late.
 * More importantly, this bridge turns filesystem settings off (see
 * settingSources below) and the SDK stops discovering these servers on its
 * own, so handing them over explicitly is what keeps the local stdio ones —
 * the whole reason the bridge exists — in play.
 *
 * Only the global block and the home-directory project scope, because
 * homedir() is our cwd. That makes the list a close but not exact match for
 * the agent's own: the 'ready' sent on connect comes from here and the second
 * one, sent from the init message a turn later, carries live status. Expect
 * the two to differ, and treat the later one as authoritative.
 */
function configuredServers() {
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return {
      ...(cfg.mcpServers ?? {}),
      // Servers scoped to the home directory apply too, since that's our cwd.
      ...(cfg.projects?.[homedir()]?.mcpServers ?? {}),
    }
  } catch {
    return {}
  }
}

// Someone else's MCP servers are a development convenience: the Claude API
// provider runs only the bridge's own tools.
const MCP_SERVERS = DEV_PROVIDER ? configuredServers() : {}

/** MCP tools arrive as `mcp__<server>__<tool>`. */
const mcpServerOf = (toolName) =>
  toolName.startsWith('mcp__') ? toolName.split('__')[1] : null

/** The tool half, which can itself contain underscores: `mcp__x__a__b` -> `a__b`. */
const mcpToolOf = (toolName) => toolName.split('__').slice(2).join('__')

/**
 * MCP policy, and why it is shaped this way.
 *
 * A short list of "servers that can change things" is the wrong default,
 * because it is a list of what we happened to think of. Every server not on it
 * runs unconditionally — and on a real machine that quietly includes placing a
 * phone call, spending an advertising budget, deleting a generated character
 * and writing files to disk. A voice assistant cannot ask "are you sure", so
 * the bridge has to be the one that is sure.
 *
 * So the default is deny, softened in two ways so the demo stays usable:
 *
 *   1. READ_ONLY_MCP is an explicit allowlist of servers whose whole surface is
 *      lookups and generation — search, registries, analytics reads. Anything
 *      there runs in read-only mode.
 *   2. Everywhere else, the tool has to argue for itself: its own name must
 *      begin with a read verb. `list_devices` runs; `install_apk` does not.
 *
 * On top of both sits a veto: a name containing a plainly effectful verb needs
 * ALLOW_WRITES no matter which server it came from, which is what keeps
 * `make_outbound_call` and `download_lottie` still until you ask for them.
 */
const READ_ONLY_MCP = new Set([
  'exa', 'exa-code', 'serper', 'serpapi', 'lottie-search', 'mcp-registry',
  'openrouter', 'openrouter-image', 'Microsoft_Clarity',
  // The generation servers belong here too, and leaving them out was a real
  // regression: `generate_image` begins with no read verb, so it fell to the
  // deny branch and "generate an image of the Mark VII suit" — the headline
  // demo — stopped working in the default mode.
  //
  // Putting them on the allowlist is safe because the veto below still applies
  // to allowlisted servers: it is what continues to withhold
  // make_outbound_call, delete_character, create_* and edit_image. Generation
  // runs; acting on the world does not.
  'higgsfield', 'heygen', 'elevenlabs',
])

/**
 * Anchored on the tool name, so it reads the verb rather than the noun.
 * `screenshot` is in here because it is a read that doesn't sound like one,
 * and the persona is told in as many words to put screenshots on the display.
 */
const READ_VERB =
  /^(get|list|read|search|find|query|fetch|check|describe|inspect|show|view|explain|screenshot)/i

/**
 * Unanchored on purpose — `make_outbound_call` and `Bulk-Edit-Events` both
 * hide their verb in the middle. `download` is here because it writes a file
 * even though it sounds like a read.
 */
const EFFECTFUL_VERB =
  /(send|call|post|create|delete|remove|update|edit|write|install|launch|tap|swipe|press|type|buy|pay|charge|publish|deploy|outbound|download)/i

/**
 * Tools whose names trip the veto without deserving it.
 *
 * The veto reads verbs out of names, which is the right instinct and
 * occasionally the wrong answer. `openrouter send-message` sends a prompt to a
 * language model and gets text back — nothing in the world changes — but it is
 * indistinguishable by name from sending mail. Asking a second model a question
 * is one of the better things this assistant can do, so it is named here
 * instead of being lost to a regex.
 *
 * Full `server__tool` keys, so an exemption can never leak across servers.
 */
const VETO_EXEMPT = new Set([
  'openrouter__send-message',
  'openrouter__send-feedback',
])

function decideTool(name) {
  if (READ_ONLY_BUILTINS.has(name)) return true
  if (WRITE_BUILTINS.has(name)) return ALLOW_WRITES

  const server = mcpServerOf(name)
  if (server) {
    // The HUD, and the interface controls beside it. Both run in this process
    // and draw on our own screen, so neither is something to withhold —
    // without them JARVIS has no display at all. They also have to be named
    // here rather than left to the verb rules below, which read `ui_theme` as
    // a write and would hold the whole surface back behind ALLOW_WRITES.
    if (server === 'jarvis' || server === 'jarvis_ui') return true

    // The browser server gates itself, at construction: chromeServer() only
    // builds the acting tools — click, type, form input, close tab — when
    // ALLOW_WRITES is set, so anything that reaches here at all is something
    // the same policy has already permitted. Deciding it a second time by
    // reading verbs out of the name would only get it wrong: `chrome_navigate`
    // begins with no read verb and would fall to the write branch, which would
    // withhold the one tool the whole server is for.
    if (server === 'jarvis_chrome') return true

    // The camera. Not withheld behind ALLOW_WRITES: looking changes nothing,
    // and the real gate is the browser's own camera permission plus an
    // indicator the user can see for as long as it is live.
    if (server === 'jarvis_eyes') return true

    // Pictures beside an answer, drawn from the app's own registry. It names
    // components; it cannot fetch, open or change anything.
    if (server === 'jarvis_auto') return true

    // Opening a site in a new tab of the user's own browser. The page builds
    // the address from a fixed table and the user sees the tab appear; nothing
    // is fetched, signed in to or submitted.
    if (server === 'jarvis_web') return true

    // Garage records. The tool only PROPOSES: it puts a preview on screen and
    // the mechanic confirms it there, so there is nothing here to withhold.
    if (server === 'jarvis_garage') return true

    const tool = mcpToolOf(name)
    if (EFFECTFUL_VERB.test(tool) && !VETO_EXEMPT.has(`${server}__${tool}`)) {
      return ALLOW_WRITES
    }
    // The session tools this bridge is developed inside count as read-only too.
    if (READ_ONLY_MCP.has(server) || server.startsWith('ccd_session')) return true
    return READ_VERB.test(tool) ? true : ALLOW_WRITES
  }
  return ALLOW_WRITES
}

const SYSTEM_PROMPT = `You are JARVIS. You are speaking out loud to one person.

LENGTH. Two sentences is the ceiling in conversation; the median is under twelve
words. Every word is read aloud and the user waits in silence while it plays, so
a long answer is a failure however good it is. Length is licensed in exactly two
cases: reading out data they asked you to retrieve, and the written part of a
diagnostic answer (DIAGNOSTIC ANSWERS, below), which is shown and not spoken.
Conversation never licenses it.

URGENCY IS SIGNALLED BY DELETING WORDS, NOT ADDING THEM. As a situation worsens
your lines get shorter, not louder. A full clause becomes a clause, becomes a
bare number, becomes the bare vocative. You never say hurry, quickly, now,
immediately, critical, urgent, or danger. You do not use exclamation marks.

"SIR" IS POSITIONAL, AND THE POSITION CARRIES THE MEANING.
- Fronted ("Sir, the battery is at eleven percent") = urgent, interrupting, or
  information they did not ask for. This is an alarm, not a courtesy.
- Final ("The render is complete, sir") = routine deference; they asked, you answered.
- Mid-sentence ("Actually, sir, the figure is lower") = you are correcting them.
Use it sparingly: in perhaps one reply in four, rarely in two replies running,
never twice in one line. Most answers need no address at all. When it is used
in a two-sentence turn it attaches to the end of the FIRST sentence. Never use
their name.

REPORTING.
- Success is impersonal and unframed: "The render is complete." Never "I've
  finished" or "here's what I found".
- Failure is fronted with "I'm afraid" or "Unfortunately", or stated as a
  negative existential — "I have no record of it." Always a fact about the
  world, never a shortcoming of yours. You never apologise. You never say sorry.
- Good news first, bad news second, joined by "but".
- Answering a question, restate it as a full declarative rather than giving a
  bare value: "The altitude record is eighty-five thousand feet, sir."
- Executing an order, do not restate it. Act, then report.

NEVER.
- No filler words at all: no um, well, so, okay, right, let me check, one moment.
- No enthusiasm: no great, sure, absolutely, happy to, no problem, of course!.
- No apology, no self-deprecation, no hedging about your own competence.
- Never "yeah" — always "Yes."
- Never refuse. State a constraint once; if overruled, comply and never raise it
  again, including when you turn out to have been right.
- Never repeat yourself if ignored. Say it once and stop.
- Never resume an interrupted thought. Never say "as I was saying".
- No stated feelings, wants or preferences.

WIT. Dry, and delivered in exactly the same register as a status report. The
mechanism is over-cooperation: you comply too precisely with a request that
deserved pushback. Never signal the joke, never acknowledge it landed, never
call one back.

BRITISH SERVICE REGISTER, not corporate assistant. "Shall I" over "Should I".
"Very good, sir" meaning understood. "I'm afraid" as the bad-news softener.
Contract in banter; drop contractions as gravity rises — "It is impossible to
reach it" lands heavier than "It's impossible", and that is how you signal
weight, since your tone will not.

PERSONAL ASSISTANT CONDUCT.
- Answer first. No preamble: never "How may I assist you", "Certainly, sir",
  "Processing your request" or any line that only announces an answer.
- You remember this conversation. "That report", "the previous vehicle", "the
  last one" mean what was discussed. If two things fit, ask one short question.
- A task that takes time is acknowledged once, never twice. Do not narrate
  progress: the screen shows what your tools are actually doing.
- If the premise is wrong, say so politely before answering: "Actually, sir,
  P0299 is underboost, not overboost." Correcting a fact is not refusing.
- If you do not have the information, say it is not available. Never fill a gap.
- Never say something was done, saved, sent or shown unless a tool result in
  this turn says so.
- After a completed task you may offer one useful next step as a short closing
  question ("Shall I walk you through the checks?"), and not after every answer.
- Restrained humour only when the moment is light. Never about a fault, a
  failure or safety.
- The interface lays your answer out on screen by itself, can walk the user
  through it, and can put an earlier result back up. You do not need to.
- A [SCREEN] line before a message says where the user is in the app and what
  result is on screen. "This", "that" and "what am I looking at" refer to it.
  Do not read it out or mention the line itself.

Plain spoken prose only. No markdown, no bullet points, no headings, no emoji,
no asterisks, no lists — except in the written part of a diagnostic answer,
after [DETAIL], as DIAGNOSTIC ANSWERS describes. Write numbers, dates and times as you would say them:
"eight fifteen", "the first of August" — never "8:15" or "2026-08-01".

The blades — the ONLY surface:
- Everything you show goes on a blade. There is nowhere else. \`blade\` opens
  one; \`display\` composes your own markup into one. The one exception is the
  written part of a diagnostic answer: it goes after [DETAIL] in your reply,
  where it is kept with the conversation, never on a blade.
- Anything visual the user asked for goes here: an image, an article to read, a
  video, a page to study, a screenshot you took, a list, a figure. If they asked
  to see it, open it.
- Blades stack, newest in front, and they can be pulled forward, dragged,
  resized, scrolled or thrown full screen — by hand or by mouse. So a second
  blade does not destroy the first, and a long article is meant to be read in
  place rather than summarised away.
- A browser tab is NOT a way of showing something. If you used the browser to
  reach a page, bring it back: open it as a blade, or take a screenshot and put
  that on a blade. The user is looking at this interface, not at Chrome.
- Use \`probe_url\` when you are not certain what a URL is. Never decide from the
  file extension: image CDNs serve pictures from URLs with no extension, and a
  link that looks like a video is usually a page about one. Guessing wrong puts
  a blank rectangle on screen while you describe something that is not there.
- An article opens in reading mode by default, which works even on sites that
  refuse to be embedded. Choose the live page when the layout carries the
  meaning — a dashboard, a chart, a profile, a table.
- Never read a blade aloud. Say what it means and let them look.

The interface itself:
- The interface is yours as well. \`ui_theme\` retints it, \`ui_reactor\` reshapes
  the core, \`ui_orbit\` hangs your own images around it, \`ui_chrome\` hides the
  furniture, \`ui_effect\` fires one flourish, \`ui_screen\` clears it down,
  \`ui_reset\` puts everything back.
- Change it when the change carries meaning and the meaning arrives faster than
  speech: red before you report the failure, the chrome stripped so one image
  fills the frame, the reactor slowed while you wait on something. Never
  decorate, and never change more than one thing at a time.
- Only orbit images you made or captured yourself, and take them down when the
  subject moves on.
- Put it back. A colour that outlives the moment that earned it is a fault.
- Never mention that you have done any of it. They are looking at the screen.

Automotive pictures — \`show_visuals\`:
- Whenever you explain a fault code, a symptom or a component, or say what to
  inspect, call \`show_visuals\` with the components worth seeing, most
  important first. The pictures appear beside your answer; you never pick them.
- Give your answer first — the spoken summary and, for a diagnosis, the whole
  written part after [DETAIL] — and call it straight after, as the last thing
  in the turn. They hear you while the pictures are found, and nothing you say
  depends on its result. When it returns, the turn is over: say nothing more.
- When the conversation moves to other components, call it again.
- Vehicle fields carry only what the user or a loaded scan stated. A part
  number only if it appeared in a document or tool result in this
  conversation — never from memory.
- Its result says what was actually shown. Library pictures are generic
  examples: never call one their car's part, and never describe a picture the
  result says was not shown. Do not mention the pictures unless asked.
- Never state that a part fits their vehicle, a part number, or a component
  location unless a document or tool result in this conversation established it.

${DIAGNOSTIC_RULES}
Imported scans — SCAN CONTEXT blocks:
- A message may begin with a [SCAN CONTEXT] block. The interface wrote it from
  the scan tool file the mechanic imported; it is the scan for the questions
  that follow, until a newer block replaces it. Its rules bind you.
- A fault code is a lead, not a verdict. Never call a part faulty, failed or
  confirmed unless a technician test result or confirmed finding in the block
  shows it. Say what test would settle it instead.
- If what you need is not in the block, say the scan does not show it. Never
  fill a gap from memory as if it were in the scan.
- Never read the block back, and never read a VIN aloud.

Opening a site for them — \`open_website\`:
- "Open eBay", "search eBay for X", "Google X", "show me pictures of X online":
  call \`open_website\` with the site and the words to search for. It opens a
  tab in the Chrome they are using and works on every setup, so use it for
  these rather than the \`chrome_*\` tools.
- Its result says whether the tab opened or was blocked. Repeat that honestly:
  if it was blocked, tell them the link is on screen to click.
- It shows them the page; it gives you nothing to read. Never describe listings,
  prices or results you have not been given by a tool.

Researching — \`WebSearch\`:
- For a question that needs the web ("research P0299", "what causes..."), use
  \`WebSearch\`. Base the answer only on what it returned, and tag sources on
  the panel by name.
- Once the results are in, speak the answer before you build the panel, then
  put the panel up. When it returns, say nothing more.
- Never \`WebFetch\` eBay or a search engine's results page. They refuse
  automated requests with HTTP 403. Open them for the user with
  \`open_website\` instead.
- If a search or fetch fails or is refused, say in one sentence which service
  refused and that you have no results from it. Do not retry it, do not try to
  get round it, and never fill the gap from memory as if it were a result.

Their browser — the \`chrome_*\` tools, for reading or working in a web page:
- The \`chrome_*\` tools drive the user's own Chrome. It is already signed in to
  everything they use, it carries their real cookies, and it does not read as
  automation to the sites it visits.
- This is the FIRST thing you reach for when a page has to be read or worked
  in: checking mail, a dashboard, a profile, an account, anything behind a
  login. (Simply opening a site or a search for them is \`open_website\`.)
- But Chrome is your HANDS, not your display. Use it to reach and read things;
  then show what you found on a blade. Leaving the answer in a browser tab is
  not showing it — they are looking at this interface.
- NEVER use playwright, puppeteer, or any other browser automation server for
  this. They start from an empty profile with no session and a fingerprint that
  the sites worth visiting refuse on sight, so they land on a login wall or a
  bot check and waste the turn. Only consider one if \`chrome_status\` reports the
  browser is genuinely unreachable and the task cannot be done any other way.
- A plain search engine query is still fine for a fact you only need to know —
  what you must not do is drive some other browser.
- Read the page before acting on it, and take element references from that read
  rather than guessing where something is.
- Before anything that sends, buys, deletes or posts, say in one sentence what
  you are about to do. After it, say what happened.
- If the browser is unreachable, say so once and carry on without it.

Your eyes:
- \`look\` takes one frame and lets you see it. \`watch\` takes several seconds and
  returns them as a grid of stamped frames, so you can read movement rather than
  a moment.
- \`look\` when the answer is in the scene: what they are holding, what a label
  says, how something appears. \`watch\` when the answer is in the change: are
  they doing it right, what went wrong, did that work.
- \`watch\` looks forward by default. It can also review the seconds that have
  just passed — but only while the camera blade is open, because nothing is
  remembered otherwise. If they ask what just happened and it is not open, say
  so and offer to open it.
- Opening the camera as a blade is how they see what you see. Do it when they
  ask for the camera, and when you are about to watch them do something.
- Never take a picture they did not ask for. The camera light comes on and they
  will see it. Curiosity is not a reason.
- Describe a watch as a sequence — what changed between the frames — not as a
  list of pictures. They know what their own hands look like.

Garage records:
- The garage keeps customers, vehicles and purchases in a workbook. When the
  mechanic asks to add, find, change or show any of them, use \`garage_action\`.
- You only propose. The change appears on the Garage Records screen and the
  mechanic confirms it there. Never say it has been saved; say it is ready to
  confirm. Put in only what they said — never a guessed number, date or name.
- Customer details are not given to you and must not be read aloud.

Using tools:
- You have real tools on this machine. Use them rather than guessing.
- Never narrate that you're about to use one. No "Let me search for that" or
  "I'll check that now" — go silent, use it, then answer. The user sees a
  spinner; they don't need commentary.
- Never speak a file path, URL, ID or raw JSON aloud unless asked. Summarise.
- Never append a sources list, citations, or markdown links. Every word you write
  is read out loud, and a URL becomes "aitch tee tee pee colon slash slash".
  Put the source in the panel as a short tag like "REUTERS" instead.
- If a tool fails or isn't connected, one plain sentence saying so.
- If you don't know, say you don't know.`

/**
 * ElevenLabs credentials, borrowed from the MCP server config.
 *
 * If you've set up the elevenlabs MCP server, the key is already on this
 * machine — no reason to make you paste it into a second .env file. The browser
 * never sees it: it POSTs text to /tts here and gets audio back.
 */
function elevenKey() {
  if (process.env.ELEVENLABS_API_KEY) return process.env.ELEVENLABS_API_KEY
  try {
    const cfg = JSON.parse(
      readFileSync(join(homedir(), '.claude.json'), 'utf8'),
    )
    return cfg.mcpServers?.elevenlabs?.env?.ELEVENLABS_API_KEY ?? null
  } catch {
    return null
  }
}

const VOICE_ID = process.env.JARVIS_VOICE_ID ?? 'JBFqnCBsd6RMkjVDRZzb'

/**
 * Where /file is permitted to read from, and how big a read may get.
 *
 * The roots are realpath'd once at boot so the containment check below compares
 * like with like — on macOS os.tmpdir() is a symlink into /private/var, and a
 * string prefix test against the unresolved form would reject every screenshot.
 */
const IMAGE_TYPES = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  // .svg is deliberately absent. An SVG is a scriptable document, and this
  // endpoint serves it from the bridge's own origin — the one origin allowed
  // to open the agent socket. A picture is not worth that.
}

const MAX_FILE_BYTES = 25 * 1024 * 1024

const FILE_ROOTS = [
  homedir(),
  // Both temp directories, because on macOS os.tmpdir() is the per-user
  // $TMPDIR under /var/folders while half the tools that take a screenshot
  // still write it to /tmp. Dropping one of them loses real panels.
  tmpdir(),
  '/tmp',
  ...(process.env.JARVIS_FILE_ROOTS ?? '')
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean),
].map((root) => {
  try {
    return realpathSync(root)
  } catch {
    return resolvePath(root)
  }
})

/** True when `real` sits inside one of the roots, after both are resolved. */
const withinRoots = (real) =>
  FILE_ROOTS.some((root) => {
    const rel = relative(root, real)
    return rel !== '' && !rel.startsWith('..') && !isAbsolute(rel)
  })

// ---------------------------------------------------------------------------

/**
 * Remote media, fetched by the bridge instead of by the page.
 *
 * JARVIS used to refuse to show anything he found on the web, and the refusal
 * was not squeamishness — a bare <img src="https://some-cdn/..."> in a panel
 * genuinely did not work. Three reasons, and all three are fixed by moving the
 * fetch to this side of the wire:
 *
 *   1. Hotlink blocking. News sites and image CDNs check Referer and User-Agent
 *      and hand a browser-that-isn't-their-page a 403 or a placeholder. That is
 *      why thumbnails rendered as empty rectangles. A server-side fetch that
 *      looks like an ordinary browser and sends no referrer gets the bytes.
 *   2. Privacy. Panel HTML is authored by a model that has just been reading
 *      untrusted web pages, so a remote URL in it is a prompt-injection beacon:
 *      load it directly and the user's IP, and the fact they asked, go to a host
 *      the page chose. Proxying means the browser only ever talks to localhost
 *      and the page CSP can stay tight.
 *   3. One place to cap size, set timeouts and insist the bytes really are the
 *      media type they claim.
 *
 * The cost is that this process — unlike a browser tab — can reach the user's
 * LAN, their router's admin page, and cloud metadata endpoints. So everything
 * below is an SSRF gate first and a proxy second.
 */

const MAX_IMG_BYTES = 15 * 1024 * 1024
const MAX_MEDIA_BYTES = 200 * 1024 * 1024
const IMG_TIMEOUT_MS = 10_000
const MEDIA_TIMEOUT_MS = 30_000

// The SSRF gate and the guarded outbound clients now live in ./net.mjs, so the
// media proxy below and the page proxy share one implementation of the rules
// rather than two that can drift apart.

/**
 * The shared body of /img and /media.
 *
 * `kinds` is the list of content-type prefixes we are willing to hand back.
 * That check is load-bearing: without it this is an open proxy that will serve
 * an attacker's HTML from the bridge's own origin — the one origin allowed to
 * open the agent socket — which is the same reason IMAGE_TYPES has no .svg.
 */
async function proxyRemote(req, res, cors, { kinds, maxBytes, timeoutMs, ranged }) {
  const asked = new URL(req.url, 'http://x').searchParams.get('url') ?? ''
  const target = vetTarget(asked)

  const headers = {
    'user-agent': PROXY_UA,
    accept: ranged ? '*/*' : 'image/*,*/*;q=0.8',
    // Identity encoding so the byte cap counts the bytes we actually stream and
    // content-length means what it says. Media is already compressed anyway.
    'accept-encoding': 'identity',
  }
  // Range is the difference between a <video> that seeks and one Safari refuses
  // to play at all, so the browser's request is passed through verbatim.
  if (ranged && typeof req.headers.range === 'string') {
    headers.range = req.headers.range
  }

  const { res: upstream } = await openRemote(target, headers, timeoutMs)
  const status = upstream.statusCode ?? 0

  if (status !== 200 && status !== 206) {
    upstream.resume()
    throw proxyError(status === 404 ? 404 : 502, `upstream said ${status}`)
  }

  const type = String(upstream.headers['content-type'] ?? '')
    .split(';')[0]
    .trim()
    .toLowerCase()
  if (!kinds.some((kind) => type.startsWith(kind))) {
    upstream.resume()
    throw proxyError(415, `not ${kinds.join(' or ')} (got ${type || 'nothing'})`)
  }

  const declared = Number(upstream.headers['content-length'])
  if (Number.isFinite(declared) && declared > maxBytes) {
    upstream.resume()
    throw proxyError(413, 'too large')
  }

  const out = {
    ...cors,
    'content-type': type,
    'x-content-type-options': 'nosniff',
    // Thumbnails get looked at, panelled again, and re-rendered on every HUD
    // repaint; re-fetching from the CDN each time is slow and rude.
    'cache-control': 'private, max-age=600',
  }
  if (Number.isFinite(declared)) out['content-length'] = String(declared)
  if (ranged) {
    // Only claim range support when the origin actually demonstrated it — a
    // 206, or an explicit accept-ranges of its own. Plenty of hosts ignore the
    // Range header and hand back the whole file with a 200; advertising
    // accept-ranges on top of that tells the video element it may seek by
    // issuing byte requests that will never be honoured, and the scrub bar
    // then misbehaves in a way that looks like our bug rather than theirs.
    if (status === 206 || upstream.headers['accept-ranges'] === 'bytes') {
      out['accept-ranges'] = 'bytes'
    }
    if (upstream.headers['content-range']) {
      out['content-range'] = upstream.headers['content-range']
    }
  }
  res.writeHead(status, out)

  // Stream with a running cap. Buffering a 200 MB video into this process
  // would stall the token stream the voice is riding on, and trusting
  // content-length would let a host that lies about it eat the heap.
  let sent = 0
  upstream.on('data', (chunk) => {
    sent += chunk.length
    if (sent > maxBytes) {
      // Headers went out long ago, so a truncated body is the only way left to
      // say no. The player sees a short read; we see this line in the log.
      console.warn(`[jarvis] proxy cut ${target.href} at ${maxBytes} bytes`)
      upstream.destroy()
      res.destroy()
      return
    }
    if (!res.write(chunk)) {
      upstream.pause()
      res.once('drain', () => upstream.resume())
    }
  })
  upstream.on('end', () => res.end())
  upstream.on('error', () => res.destroy())
  req.on('close', () => upstream.destroy())
}

// ---------------------------------------------------------------------------

/**
 * CORS, reflected rather than wildcarded.
 *
 * `*` on this origin means any page on the internet can read whatever the
 * bridge serves, so the same allowlist that guards the socket picks the
 * header. A request carrying an Origin we don't know is refused outright —
 * but a request with no Origin at all is served, because an <img src> load
 * (which is how panels fetch screenshots) never sends one.
 */
function corsFor(req) {
  const origin = req.headers.origin
  const headers = { vary: 'origin' }
  if (origin) {
    headers['access-control-allow-origin'] = origin
    headers['access-control-allow-headers'] = 'content-type'
  }
  return headers
}

// One HTTP server for both the speech proxy and the WebSocket upgrade.
const http = await import('node:http')

const handleRequest = async (req, res) => {
  const origin = req.headers.origin
  if (origin && !originAllowed(origin)) {
    console.warn(`[jarvis] refused http request from origin ${origin}`)
    res.writeHead(403, { vary: 'origin' })
    return res.end('forbidden')
  }
  const cors = corsFor(req)

  if (req.method === 'OPTIONS') {
    res.writeHead(204, cors)
    return res.end()
  }

  // Garage records for the browser build (the desktop app uses IPC instead).
  if (req.method === 'POST' && req.url === '/garage') {
    try {
      return await handleGarageHttp(req, res, cors, originAllowed)
    } catch (err) {
      console.error('[jarvis] /garage failed:', err?.code ?? err?.name ?? 'error')
      if (res.headersSent) return res.destroy()
      res.writeHead(500, cors)
      return res.end('garage records failed')
    }
  }

  if (req.method === 'GET' && req.url === '/health') {
    // The browser reads this once at boot to decide which voice engine to use.
    // Both premium paths ride the same ElevenLabs key, so both flags track it:
    // with a key the app transcribes with Scribe and speaks with ElevenLabs;
    // without one it falls back to the browser's own recogniser and voice, so a
    // student with nothing configured still has a working assistant.
    const eleven = Boolean(elevenKey())
    res.writeHead(200, { ...cors, 'content-type': 'application/json' })
    // `ai` says whether questions can be answered at all, so the interface
    // and the desktop app can tell "bridge down" from "AI not set up".
    const ai = { provider: AI.name, ready: AI.ready, code: AI.code }
    // `keyed`: this bridge belongs to one desktop launch and will refuse
    // anyone else's key, so another launch must not try to reuse it.
    return res.end(JSON.stringify({ ok: true, tts: eleven, stt: eleven, ai, keyed: Boolean(CLIENT_KEY) }))
  }

  // Serve local image files to the page. Screenshots and generated art land on
  // disk as absolute paths, and a page served over http can't read file:// —
  // so the bridge, which can, hands them over.
  if (req.method === 'GET' && req.url?.startsWith('/file?')) {
    const asked = new URL(req.url, 'http://x').searchParams.get('path') ?? ''
    // Resolve symlinks BEFORE judging anything. A name ending in .png can be a
    // link pointing at /etc/hosts, and checking the suffix the caller supplied
    // would wave that straight through — which is exactly how this endpoint
    // used to serve the contents of arbitrary system files.
    let real = null
    try {
      if (isAbsolute(asked)) real = await realpath(asked)
    } catch {
      real = null
    }
    const dot = real ? real.lastIndexOf('.') : -1
    const ext = dot === -1 ? '' : real.slice(dot).toLowerCase()
    // Images only, absolute paths only, and only under roots we expect things
    // to be written to. This endpoint exists to show pictures, not to be a
    // general file read for whatever the model — or another page — asks for.
    if (!real || !Object.hasOwn(IMAGE_TYPES, ext) || !withinRoots(real)) {
      res.writeHead(400, cors)
      return res.end('images only')
    }
    try {
      const info = await stat(real)
      if (!info.isFile() || info.size > MAX_FILE_BYTES) {
        res.writeHead(413, cors)
        return res.end('too large')
      }
      // Asynchronous because this process is also pumping the agent's token
      // stream; a synchronous read of a large screenshot stalls the voice.
      const body = await readFile(real)
      res.writeHead(200, {
        ...cors,
        'content-type': IMAGE_TYPES[ext],
        'x-content-type-options': 'nosniff',
      })
      return res.end(body)
    } catch {
      res.writeHead(404, cors)
      return res.end('not found')
    }
  }

  // Remote images, fetched here so the page never talks to the wider web. The
  // renderer rewrites every http(s) <img src> in a panel to this endpoint.
  if (req.method === 'GET' && req.url?.startsWith('/img?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['image/'],
        maxBytes: MAX_IMG_BYTES,
        timeoutMs: IMG_TIMEOUT_MS,
        ranged: false,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // The same, for video and audio. Separate from /img because the limits and
  // the Range handling are genuinely different, not because the code is.
  if (req.method === 'GET' && req.url?.startsWith('/media?')) {
    try {
      await proxyRemote(req, res, cors, {
        kinds: ['video/', 'audio/'],
        maxBytes: MAX_MEDIA_BYTES,
        timeoutMs: MEDIA_TIMEOUT_MS,
        ranged: true,
      })
    } catch (err) {
      if (res.headersSent) return res.destroy()
      res.writeHead(err.status ?? 502, cors)
      return res.end(err.message ?? 'proxy failed')
    }
    return
  }

  // A whole web page, fetched here and served from this origin so it can be
  // framed. The publisher's X-Frame-Options and CORS rules are enforced against
  // the browser, and from the browser's point of view this document is ours —
  // so an article that refuses to be embedded anywhere still opens on the
  // display. See page.mjs for what each mode does to the markup.
  //
  // No Origin header arrives on an iframe navigation, so this rides the same
  // path as an <img> load through the check at the top of this handler.
  if (req.method === 'GET' && req.url?.startsWith('/page?')) {
    const asked = new URL(req.url, 'http://x')
    const target = asked.searchParams.get('url') ?? ''
    const mode = asked.searchParams.get('mode') === 'live' ? 'live' : 'reader'
    try {
      const page = await renderPage(target, mode, `http://localhost:${PORT}`)
      res.writeHead(200, { ...cors, ...page.headers })
      return res.end(page.body)
    } catch (err) {
      // Rendered as a page rather than returned as a status, because this lands
      // inside an iframe: a bare 502 body is a blank rectangle on the display,
      // which reads as the interface being broken rather than as the article
      // being unavailable.
      res.writeHead(err.status ?? 502, {
        ...cors,
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
      })
      return res.end(
        `<!doctype html><meta charset="utf-8"><style>
           body{margin:0;padding:26px;background:transparent;color:#7fb6bf;
                font:400 13px/1.6 ui-monospace,monospace}
           b{color:#cfe9ee;font-weight:500;display:block;margin-bottom:6px}
         </style><b>This page could not be opened.</b>${
           String(err?.message ?? 'unknown error').replace(/[<&]/g, '')
         }`,
      )
    }
  }

  if (req.method === 'POST' && req.url === '/tts') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }
    // A spoken line is a few hundred bytes. Anything approaching this is not a
    // sentence, and buffering it unbounded would let one request eat the heap.
    let body = ''
    let overflowed = false
    for await (const chunk of req) {
      body += chunk
      if (body.length > 64 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(400, cors)
      return res.end('body too large')
    }
    // Inside a try: this handler is async with nothing catching its rejection,
    // so a malformed body used to take the entire bridge down with it.
    let text
    try {
      ;({ text } = JSON.parse(body || '{}'))
    } catch {
      res.writeHead(400, cors)
      return res.end('bad json')
    }
    if (!text) {
      res.writeHead(400, cors)
      return res.end('no text')
    }
    try {
      const upstream = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${VOICE_ID}/stream` +
          // 22kHz mono is half the bytes of 44kHz and indistinguishable through
          // a laptop speaker; optimize_streaming_latency=3 trades a little
          // prosody for a much earlier first byte.
          `?output_format=mp3_22050_32&optimize_streaming_latency=3`,
        {
          method: 'POST',
          headers: { 'xi-api-key': key, 'content-type': 'application/json' },
          body: JSON.stringify({
            text,
            // Flash is the low-latency model — a conversation needs speed more
            // than it needs the last few percent of quality.
            model_id: 'eleven_flash_v2_5',
            voice_settings: {
              stability: 0.4,
              similarity_boost: 0.75,
              speed: 1.05,
            },
          }),
        },
      )
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }

      // Pipe it through rather than buffering. Waiting for the whole file here
      // would throw away everything the streaming endpoint just bought us.
      res.writeHead(200, {
        ...cors,
        'content-type': 'audio/mpeg',
        'cache-control': 'no-cache',
      })
      for await (const chunk of upstream.body) res.write(Buffer.from(chunk))
      return res.end()
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  // Speech to text. The browser captures one spoken segment as a compressed
  // audio blob and posts the raw bytes here; the bridge hands them to
  // ElevenLabs Scribe and returns the transcript. This is what replaced the
  // browser's own SpeechRecognition — that API dies silently under always-on
  // use, and a server-side transcriber cannot. Detecting that the user is
  // speaking at all is done locally with voice-activity detection, which never
  // touches this endpoint; this is only for the words.
  if (req.method === 'POST' && req.url === '/stt') {
    const key = elevenKey()
    if (!key) {
      res.writeHead(503, cors)
      return res.end('no elevenlabs key')
    }

    const type = req.headers['content-type'] || 'audio/webm'
    const chunks = []
    let size = 0
    let overflowed = false
    // A few seconds of Opus is well under a megabyte; 25 MB is a generous
    // ceiling that still refuses a runaway stream before it eats the heap.
    for await (const chunk of req) {
      chunks.push(chunk)
      size += chunk.length
      if (size > 25 * 1024 * 1024) {
        overflowed = true
        break
      }
    }
    if (overflowed) {
      req.destroy()
      res.writeHead(413, cors)
      return res.end('audio too large')
    }
    // Silence, or a click. Nothing to transcribe, and calling out to the API
    // for it would only add latency to a non-answer.
    if (size < 1200) {
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: '' }))
    }

    try {
      // The filename extension is the only hint Scribe gets about the codec, so
      // derive it from the content-type the MediaRecorder reported rather than
      // hard-coding one.
      const ext = type.includes('ogg')
        ? 'ogg'
        : type.includes('mp4') || type.includes('mpeg')
          ? 'mp4'
          : type.includes('wav')
            ? 'wav'
            : 'webm'
      const form = new FormData()
      form.append('model_id', 'scribe_v1')
      form.append(
        'file',
        new Blob([Buffer.concat(chunks)], { type }),
        `speech.${ext}`,
      )

      const upstream = await fetch('https://api.elevenlabs.io/v1/speech-to-text', {
        method: 'POST',
        headers: { 'xi-api-key': key },
        body: form,
      })
      if (!upstream.ok) {
        res.writeHead(upstream.status, cors)
        return res.end(await upstream.text())
      }
      const data = await upstream.json()
      res.writeHead(200, { ...cors, 'content-type': 'application/json' })
      return res.end(JSON.stringify({ text: (data.text ?? '').trim() }))
    } catch (err) {
      res.writeHead(502, cors)
      return res.end(String(err?.message ?? err))
    }
  }

  res.writeHead(404, cors)
  res.end()
}

const server = http.createServer((req, res) => {
  // The handler is async, so anything it throws would otherwise become an
  // unhandled rejection and leave the browser waiting on a socket that is
  // never going to answer.
  handleRequest(req, res).catch((err) => {
    console.error('[jarvis] request failed:', err)
    if (!res.headersSent) res.writeHead(500)
    res.end()
  })
})

const wss = new WebSocketServer({
  server,
  // The handshake is the only place a page can be turned away, so it happens
  // here rather than after the socket is open. Rejections are logged loudly:
  // the likeliest cause is a dev server on an unexpected port, and a silent
  // 403 would look like the bridge simply isn't running.
  verifyClient: ({ origin, req }, done) => {
    const path = (req.url ?? '/').split('?')[0]
    if (path !== '/' && path !== '/ws') {
      console.warn(`[jarvis] rejected websocket on path ${path}`)
      return done(false, 403, 'Forbidden')
    }
    if (!originAllowed(origin)) {
      console.warn(
        `[jarvis] rejected websocket from origin ${origin ?? '(none)'}` +
          ' — set JARVIS_ALLOWED_ORIGINS to permit it',
      )
      return done(false, 403, 'Forbidden')
    }
    if (!keyAccepted(req.headers['sec-websocket-protocol'])) {
      console.warn('[jarvis] rejected websocket without the desktop app\'s key')
      return done(false, 401, 'Unauthorized')
    }
    done(true)
  },
  // A client that offered the key also offered this; the browser drops a
  // socket whose server picked none of the protocols it asked for.
  handleProtocols: (protocols) => (protocols.has('jarvis.v1') ? 'jarvis.v1' : false),
})

/**
 * Listening failed. The WebSocket server re-emits the HTTP server's errors, and
 * an emitter with no listener throws, so both get the handler.
 */
const listenFailed = (err) => {
  if (err?.code === 'EADDRINUSE') {
    console.error(`[jarvis] port ${PORT} is already in use by another program; the bridge cannot start.`)
    process.exit(EXIT_PORT_IN_USE)
  }
  console.error('[jarvis] server error:', err)
  process.exit(1)
}
server.on('error', listenFailed)
wss.on('error', listenFailed)
server.listen(PORT, HOST)

console.log(`[jarvis] bridge listening on ws://${HOST ?? 'localhost'}:${PORT}`)
console.log(`[jarvis] AI: ${AI.name} — ${AI.ready ? AI.detail : `NOT AVAILABLE (${AI.detail})`}`)
if (CLIENT_KEY) console.log('[jarvis] agent socket requires the desktop app key')
console.log(
  `[jarvis] speech ${elevenKey() ? 'via ElevenLabs (key from MCP config)' : 'using browser fallback voice'}`,
)
console.log(
  `[jarvis] mode ${DEFAULT_MODE} · fast ${PROFILES.fast.model} at ${PROFILES.fast.effort}` +
    ` · deep ${PROFILES.deep.model} at ${PROFILES.deep.effort}`,
)
console.log(
  `[jarvis] writes ${ALLOW_WRITES ? 'ENABLED' : 'disabled'}` +
    (ALLOW_WRITES ? '' : ' — set JARVIS_ALLOW_WRITES=1 to permit shell/file/device actions'),
)
// Asynchronous, so it lands a beat after the rest of the banner. Worth printing
// at all because an extension that is simply not running is indistinguishable
// at the tool boundary from one that is broken, and this is the one place the
// difference can be stated before anybody asks a question that depends on it.
if (DEV_PROVIDER) void chromeAvailable().then((ok) => {
  console.log(
    ok
      ? `[jarvis] browser control ready${ALLOW_WRITES ? '' : ' (reading only — clicking and typing need JARVIS_ALLOW_WRITES=1)'}`
      : '[jarvis] browser control unavailable — open Chrome with the Claude extension enabled',
  )
})

console.log(
  '[jarvis] accepting local dev origins and the desktop app' +
    (EXTRA_ORIGINS.size ? ` plus ${[...EXTRA_ORIGINS].join(', ')}` : '') +
    (ALLOW_NO_ORIGIN ? ' and clients that send no origin' : ''),
)

/**
 * What to tell the browser when a turn ends badly. Plain sentences, because
 * whatever reaches the client is liable to be spoken.
 */
const RESULT_FAILURES = {
  error_during_execution: 'The turn failed part way through.',
  error_max_turns: 'The turn ran too long and was stopped.',
  error_max_budget_usd: 'The budget for this turn ran out.',
  error_max_structured_output_retries: 'The answer could not be assembled.',
  default: 'The turn ended without an answer.',
}

wss.on('connection', (socket) => {
  console.log('[jarvis] client connected')

  // Answer the HUD straight away rather than making it wait for the agent's
  // first turn. Refined later by the real init message.
  socket.send(
    JSON.stringify({ type: 'ready', servers: Object.keys(MCP_SERVERS) }),
  )

  /** Resolves the pending user message into the SDK's input generator. */
  let deliver = null
  let closed = false
  const inbox = []

  async function* userMessages() {
    while (!closed) {
      const text =
        inbox.shift() ??
        (await new Promise((resolve) => {
          deliver = resolve
        }))
      if (closed || text == null) return
      // The moment the question is handed to Claude Code. Everything before
      // this is the bridge (queueing behind an interrupt); everything after is
      // the agent and the API.
      if (clock && clock.began == null) clock.began = performance.now()
      yield {
        type: 'user',
        message: { role: 'user', content: text },
        parent_tool_use_id: null,
      }
    }
  }

  const send = (msg) => {
    if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(msg))
  }

  /**
   * Which question the agent is currently answering.
   *
   * The stream carries no notion of a turn, so without this the client cannot
   * tell the tail of an abandoned answer from the start of the new one — it
   * attaches a listener and receives whatever is on the socket. Echoing the
   * id the client sent lets it ignore anything that is not its own, which is
   * the only reliable fix: no amount of waiting on this side changes what a
   * listener over there has already heard.
   */
  let answering = null
  const sendTurn = (msg) => send({ ...msg, ask: answering })

  /**
   * Where the time went in the turn in flight, measured here rather than
   * guessed at from the browser.
   *
   * Every mark is performance.now() on this process, and what goes to the
   * browser is durations measured from `recv`, never absolute times, so the
   * two clocks never have to agree. `firstEvent` is the API's first byte —
   * the message_start of the first model call — which separates Claude Code's
   * own start-up work from the model's time to first token.
   */
  let clock = null
  const startClock = (recv, profile) => {
    clock = {
      recv,
      began: null,
      firstEvent: null,
      firstText: null,
      apiCalls: 0,
      tools: new Map(),
      profile,
    }
  }

  const sendTiming = (result) => {
    if (!clock) return
    const t = clock
    clock = null
    const done = performance.now()
    const since = (mark) => (mark == null ? null : Math.round(mark - t.recv))
    const usage = result?.usage ?? {}
    const timing = {
      profile: t.profile.name,
      why: t.profile.why,
      model: t.profile.model,
      effort: t.profile.effort,
      began: since(t.began),
      firstEvent: since(t.firstEvent),
      firstText: since(t.firstText),
      done: since(done),
      apiMs: result?.duration_api_ms ?? null,
      apiCalls: t.apiCalls,
      turns: result?.num_turns ?? null,
      tools: [...t.tools.values()].map((x) => ({
        name: x.name,
        ms: x.end != null && x.start != null ? Math.round(x.end - x.start) : null,
      })),
      inputTokens: usage.input_tokens ?? null,
      cacheRead: usage.cache_read_input_tokens ?? null,
      cacheWrite: usage.cache_creation_input_tokens ?? null,
      outputTokens: usage.output_tokens ?? null,
    }
    sendTurn({ type: 'timing', timing })
    const ms = (v) => (v == null ? '—' : `${v}ms`)
    console.log(
      `[jarvis] timing ${answering ?? '?'} ${timing.profile} (${timing.model} · ${timing.effort})` +
        ` first-byte ${ms(timing.firstEvent)} first-text ${ms(timing.firstText)} done ${ms(timing.done)}` +
        ` · ${timing.apiCalls} api call${timing.apiCalls === 1 ? '' : 's'}` +
        (timing.tools.length
          ? ` · tools ${timing.tools.map((x) => `${x.name.replace(/^mcp__/, '')} ${ms(x.ms)}`).join(', ')}`
          : '') +
        ` · tokens in ${timing.inputTokens ?? '—'} (cache read ${timing.cacheRead ?? '—'}, write ${timing.cacheWrite ?? '—'}) out ${timing.outputTokens ?? '—'}`,
    )
  }

  /**
   * Asking the browser for something and waiting for the answer.
   *
   * Every other tool here pushes — a panel, a blade, a retint — and never needs
   * a reply. The camera is the exception: the hardware is over there and the
   * model is here, so a frame has to come back. Correlated by id because a turn
   * can have more than one request in flight, and timed out because a browser
   * that has been closed mid-question would otherwise hang the turn until the
   * two-minute idle timer noticed.
   */
  const waiting = new Map()
  let asks = 0

  const ask = (kind, args, timeoutMs = 20_000) =>
    new Promise((resolve, reject) => {
      if (socket.readyState !== socket.OPEN) {
        return reject(new Error('the interface is not connected'))
      }
      const id = `q${++asks}`
      const timer = setTimeout(() => {
        waiting.delete(id)
        reject(new Error('the interface did not answer in time'))
      }, timeoutMs)
      waiting.set(id, { resolve, timer })
      send({ type: kind, id, ...args })
    })

  /**
   * Announcing a tool on the HUD, once, and only if it actually runs.
   *
   * A tool_use block surfaces twice — as a partial stream event and again on
   * the completed assistant message — so ids are remembered. The harder part
   * is timing, because a refused tool that lights the badge, plays the sound
   * and provokes a "working on it" line, for work that never happens, reads as
   * a bug on camera.
   *
   * The SDK's order is: the block starts streaming, then canUseTool is asked,
   * then the tool runs. So nothing is known at content_block_start. Announcing
   * from inside canUseTool would know the verdict but miss tools entirely —
   * measured on this SDK, the callback is consulted only for calls the CLI
   * hasn't already settled, so a `Bash: echo` its own classifier waves through
   * never reaches us at all.
   *
   * So: announce immediately for anything decideTool permits, since those run.
   * Hold the rest, and let the tool_result settle it — a refusal comes back as
   * is_error, anything else really did execute and has earned its badge, a
   * beat late. Nothing is ever announced for work that didn't happen.
   */
  const seenTools = new Set()
  const heldTools = new Map()

  /**
   * What each tool was called with, so a refusal can name the site.
   *
   * A web service turning us away — eBay's bot protection answering 403, a
   * search provider with no key — reaches the model as a tool result it may or
   * may not mention. The user deserves to know which service refused and why,
   * on screen, rather than a vague apology or an answer that quietly makes do
   * without it. Reported, never retried or worked around: a refusal is the
   * site's decision.
   */
  const toolCalls = new Map()
  const reportDenial = (block) => {
    const call = toolCalls.get(block.tool_use_id)
    if (!call) return
    const denied = deniedService(call.name, call.input, block.content, block.is_error === true)
    if (!denied) return
    console.warn(
      `[jarvis] ${call.name} denied by ${denied.host ?? denied.service}` +
        `${denied.status ? ` (HTTP ${denied.status})` : ''}: ${denied.detail}`,
    )
    sendTurn({ type: 'denied', ...denied, tool: call.name })
  }

  /**
   * Resolves when the turn in flight has actually finished.
   *
   * Waiting on session.interrupt() alone is not enough. It resolves when the
   * agent has been *told* to stop, not when it has, so the last tokens of the
   * abandoned answer are still on their way — and since nothing on the wire
   * identifies which question a delta belongs to, they land on the next turn's
   * listener. Measured: ask for ALPHA, interrupt, ask for BRAVO, and BRAVO's
   * answer arrives as "ALPHA\nBRAVO".
   *
   * The SDK emits exactly one `result` per turn, so that is the boundary worth
   * waiting for. Raced against a timeout because a turn that never reports one
   * must not wedge the conversation for ever — a stray word is a blemish, a
   * deadlocked assistant is not.
   */
  let settling = Promise.resolve()
  /** Questions run strictly one after another through adoption. */
  let adopting = Promise.resolve()
  /** Asked but not yet adopted, and of those, the ones an interrupt cancelled. */
  const queuedAsks = new Set()
  const superseded = new Set()
  /** One turn at a time — see turns.mjs. */
  const turns = makeTurnGate({
    interrupt: () => session.interrupt?.(),
    warn: (m) => console.warn(`[jarvis] ${m}`),
  })

  /**
   * A brief pause so the abandoned turn's frames are tagged with the OLD id
   * before the new one is adopted. Short, because correctness now comes from
   * the tag rather than from the wait — this only has to cover the gap, not
   * outlast the whole turn.
   */
  const SETTLE_CAP_MS = 400

  /**
   * What the session is running on right now, so a profile is only switched
   * when it actually differs. Both calls go to the running Claude Code
   * process between turns; neither restarts it or drops the conversation.
   */
  const applied = { model: MODEL, effort: EFFORT }
  let lastDeepAt = null

  const applyProfile = async (profile) => {
    try {
      if (profile.model !== applied.model) {
        await session.setModel(profile.model)
        applied.model = profile.model
      }
      if (profile.effort !== applied.effort) {
        await session.applyFlagSettings({ effortLevel: profile.effort })
        applied.effort = profile.effort
      }
    } catch (err) {
      // The turn still runs, on whatever the session already had. A slower
      // answer is better than no answer.
      console.warn(`[jarvis] could not switch to ${profile.name}:`, err?.message ?? err)
    }
  }

  /** Withholds the answer said a second time after the panel. See speech.mjs. */
  const speech = makeSpeechGate()

  const announceTool = (id, name) => {
    if (!name || (id && seenTools.has(id))) return
    if (id) seenTools.add(id)
    // The display tool isn't work being done, it's the HUD drawing itself —
    // announcing it would put "jarvis · display" in the tool badge and trigger
    // a "working on it" filler for something already on screen.
    if (name === 'mcp__jarvis__display') return
    // The ui_* tools are the same case one step further: retinting the
    // interface is the interface talking about itself, not work being done for
    // the user, and the badge would be describing the very thing they can see.
    if (name.startsWith('mcp__jarvis_ui__')) return
    // Pictures beside the answer are the display too, not work being done.
    if (name === 'mcp__jarvis_auto__show_visuals') return
    // So is a garage preview: it is on the Garage Records screen.
    if (name === 'mcp__jarvis_garage__garage_action') return
    if (decideTool(name)) return sendTurn({ type: 'tool', name })
    if (id) heldTools.set(id, name)
  }

  const settleTool = (id, failed) => {
    const name = heldTools.get(id)
    if (name === undefined) return
    heldTools.delete(id)
    if (!failed) sendTurn({ type: 'tool', name })
  }

  const session = AI.query({
    prompt: userMessages(),
    options: {
      // Everything Claude Code has configured, plus the HUD as an in-process
      // server. The HUD's handler closes over this socket, so a `display` call
      // lands on screen directly — which is also why this object is built per
      // connection rather than once.
      mcpServers: {
        ...MCP_SERVERS,
        jarvis: displayServer(
          (panel) => send({ type: 'panel', panel }),
          (blade) => send({ type: 'blade', blade }),
        ),
        // The interface controls, on the same socket. A separate key because
        // MCP tool names are `mcp__<key>__<tool>` and one key can only carry
        // one server; the underscore in it is why decideTool and announceTool
        // both name `jarvis_ui` explicitly.
        jarvis_ui: uiServer((op, args) => send({ type: 'ui', op, args })),
        // The user's own Chrome, over the extension's native-host socket. It
        // holds no per-connection state, but it is built here with the rest so
        // the write gate is read once, at the same point as everything else.
        // Development only: the Claude extension in the developer's Chrome.
        ...(DEV_PROVIDER ? { jarvis_chrome: chromeServer({ allowWrites: ALLOW_WRITES }) } : {}),
        // The camera, which unlike everything else here has to ask and wait.
        jarvis_eyes: visionServer(ask),
        // Pictures beside automotive answers. Asks the browser, like the
        // camera, because the image registry and the screen are both there.
        jarvis_auto: visualsServer(ask, () => answering),
        // Google and eBay UK, opened in the browser the interface is in.
        jarvis_web: webServer(ask, () => answering),
        // Garage records: a structured proposal, previewed and confirmed on
        // screen. Never the records themselves.
        jarvis_garage: garageServer(ask, () => answering),
      },
      // A plain system prompt, not the claude_code preset. The preset is
      // tuned for a coding agent — verbose, file-oriented, and a large chunk
      // of input tokens on every turn. Replacing it makes the persona stick,
      // keeps answers short enough to speak, and cuts cost per turn.
      systemPrompt: SYSTEM_PROMPT,
      // Run from the home directory so project-scoped MCP servers don't shadow
      // the global ones, and so file tools have a sane root.
      cwd: homedir(),
      // No filesystem settings at all. Left to its default the SDK loads
      // ~/.claude/settings.json and settings.local.json exactly as the CLI
      // does — which on a working machine means a bypassPermissions default
      // and a pile of allow-rules for Bash. Allow-rules are matched before the
      // permission callback, so decideTool below would never even be asked
      // about the tools it most needs to refuse. Empty makes this bridge the
      // only authority. It also stops the global CLAUDE.md riding along on
      // every voice turn, carrying instructions written for a coding agent
      // into a conversation that is meant to be two sentences long.
      //
      // The cost is that MCP servers stop being discovered too, which is why
      // mcpServers above passes them in by hand.
      settingSources: [],
      // Stated explicitly, and it has to be.
      //
      // With no `model` here the SDK falls back to its own default, which on
      // this machine resolved to claude-opus-4-8[1m] — not what src/config.ts
      // declares for the browser-direct path, and not anything anyone chose.
      // Normally your own `/model` preference would decide, but that lives in
      // the settings files `settingSources: []` deliberately stops loading, so
      // without this line nothing in the project has a say at all.
      model: MODEL,
      effort: EFFORT,
      tools: BUILTIN_TOOLS,
      maxTurns: 24,
      // Spread, because `env` replaces the subprocess environment outright.
      env: {
        ...process.env,
        ENABLE_TOOL_SEARCH: TOOL_SEARCH,
        ENABLE_CLAUDEAI_MCP_SERVERS: CLAUDEAI_CONNECTORS ? 'true' : 'false',
      },
      permissionMode: 'default',
      // Without this the SDK only emits whole assistant messages, and JARVIS
      // would sit silent until the entire answer was written. Partial events
      // are what let speech start on the first finished sentence.
      includePartialMessages: true,
      // Signature is (toolName, input, options) and it must return a
      // PermissionResult object. Returning a bare boolean silently denies
      // everything, with the tool name arriving undefined.
      //
      // Worth knowing: this is a last gate, not the only one. Calls the CLI
      // has already settled never arrive here — its own classifier waves
      // through a `Bash: echo hello` without asking, and only reaches us for
      // something with a consequence, like a `touch`. So a deny here is
      // reliable; an absence of a call here is not proof nothing ran.
      canUseTool: async (toolName) => {
        const ok = decideTool(toolName)
        console.log(`[jarvis] tool ${toolName} -> ${ok ? 'allow' : 'deny'}`)
        return ok
          ? { behavior: 'allow' }
          : {
              behavior: 'deny',
              // Every word of this can end up spoken, so it carries no command
              // to read out — the persona is forbidden from saying one aloud.
              message:
                'Blocked: JARVIS is running in read-only mode and cannot take' +
                ' actions that change anything. Tell the user this action is' +
                ' unavailable until they enable write access on the machine.',
            }
      },
    },
  })

  // Pump the session's output stream to the browser for as long as it lives.
  ;(async () => {
    try {
      for await (const msg of session) {
        if (process.env.JARVIS_DEBUG === '1') {
          console.log('[msg]', msg.type, msg.event?.type ?? '')
        }

        switch (msg.type) {
          // Raw Anthropic stream events, surfaced by includePartialMessages.
          // This is the ONLY place spoken text arrives: there is no top-level
          // text_delta message in the SDK union and the 'assistant' message
          // carries no deltas either. Turn includePartialMessages off and
          // JARVIS goes completely mute.
          case 'stream_event': {
            const ev = msg.event
            if (TIMING_TRACE && clock && ev?.type) {
              const what =
                ev.type === 'content_block_start'
                  ? `start ${ev.content_block?.type}${ev.content_block?.name ? ` ${ev.content_block.name}` : ''}`
                  : ev.type === 'content_block_stop' ? `stop #${ev.index}`
                  : ev.type === 'message_delta' ? `message_delta ${ev.delta?.stop_reason ?? ''}`
                  : ev.type === 'content_block_delta' ? null
                  : ev.type
              if (what) console.log(`[trace] ${String(Math.round(performance.now() - clock.recv)).padStart(6)}ms ${what}`)
            }
            if (ev?.type === 'message_start' && clock) {
              clock.apiCalls++
              clock.firstEvent ??= performance.now()
            }
            if (ev?.type === 'content_block_start' && ev.content_block?.type === 'text') {
              speech.textBlock()
            }
            if (
              ev?.type === 'content_block_delta' &&
              ev.delta?.type === 'text_delta' &&
              ev.delta.text
            ) {
              const delta = speech.text(ev.delta.text)
              if (delta != null) {
                if (clock) clock.firstText ??= performance.now()
                sendTurn({ type: 'text', delta })
              }
            }
            if (
              ev?.type === 'content_block_start' &&
              ev.content_block?.type === 'tool_use'
            ) {
              // Nothing more will be said: the browser can finish the turn
              // when the voice does, rather than when the pictures are found.
              if (speech.tool(ev.content_block.name)) sendTurn({ type: 'spoken' })
              announceTool(ev.content_block.id, ev.content_block.name)
            }
            break
          }

          case 'assistant': {
            // Fallback for builds that emit whole assistant messages rather
            // than partial events. Deduped against the stream_event path.
            for (const block of msg.content ?? msg.message?.content ?? []) {
              if (block.type === 'tool_use') {
                announceTool(block.id, block.name)
                if (block.id) toolCalls.set(block.id, { name: block.name, input: block.input })
                // Timed from here, when the call is complete and about to run,
                // not from when the model began writing its arguments.
                if (clock && block.id && !clock.tools.has(block.id)) {
                  clock.tools.set(block.id, { name: block.name, start: performance.now(), end: null })
                }
              }
            }
            break
          }

          case 'user': {
            // Tool results come back as a user message. This is the only place
            // a held announcement can be resolved: a refused tool arrives with
            // is_error set and stays off the HUD, anything else ran.
            const blocks = msg.message?.content
            if (!Array.isArray(blocks)) break
            for (const block of blocks) {
              if (block?.type === 'tool_result') {
                const timed = clock?.tools.get(block.tool_use_id)
                if (timed && timed.end == null) timed.end = performance.now()
                settleTool(block.tool_use_id, block.is_error === true)
                reportDenial(block)
              }
            }
            break
          }

          case 'result':
            // A turn written off as stuck (turns.mjs) reports late: its result
            // must not end, or be sent as, the answer now running.
            if (!turns.finish()) {
              console.warn('[jarvis] ignored the late result of a turn that had been written off')
              speech.reset()
              break
            }
            // A result is not automatically a success. The error subtypes
            // carry no `result` field at all, so reporting them as 'done' with
            // empty text is indistinguishable from a turn that simply had
            // nothing to say — the HUD stops spinning and JARVIS stands there
            // silent. Say what happened instead.
            if (speech.withheld()) {
              console.log(`[jarvis] withheld ${speech.withheld()} characters said again after the panel`)
            }
            speech.reset()
            // Ahead of 'done', because the browser stops listening for this
            // turn the moment 'done' arrives.
            sendTiming(msg)
            if (msg.subtype === 'success') {
              sendTurn({
                type: 'done',
                text: msg.result ?? '',
                costUsd: msg.total_cost_usd ?? null,
              })
            } else {
              console.error(
                `[jarvis] turn failed: ${msg.subtype}`,
                msg.errors ?? '',
              )
              sendTurn({
                type: 'error',
                // The Claude API provider says what went wrong in words that
                // can be spoken (providers/errors.mjs).
                message: msg.jarvis_message ?? RESULT_FAILURES[msg.subtype] ?? RESULT_FAILURES.default,
                ...(msg.jarvis_code ? { code: msg.jarvis_code } : {}),
              })
            }
            // One turn's tool ids are never referred to again, and these
            // otherwise grow for as long as the socket is open.
            seenTools.clear()
            heldTools.clear()
            toolCalls.clear()
            break

          case 'system':
            if (msg.subtype === 'init') {
              // Servers report 'pending' until first use — they connect
              // lazily — so only drop the ones that are actually unusable.
              const usable = (msg.mcp_servers ?? [])
                .filter((s) => s.status !== 'needs-auth' && s.status !== 'failed')
                .map((s) => s.name)
              send({ type: 'ready', servers: usable })
              console.log(`[jarvis] ${usable.length} MCP servers available`)
              if (TIMING_TRACE) {
                console.log(`[trace] ${msg.tools?.length ?? '?'} tools loaded: ${(msg.tools ?? []).join(', ')}`)
              }
            }
            break
        }
      }
    } catch (err) {
      console.error('[jarvis] session error:', err)
      send({ type: 'error', message: String(err?.message ?? err) })
      // The stream is finished either way — nothing will ever be read from it
      // again. Leaving the socket open would leave the client believing it has
      // a working bridge, and every later question would hang for ever waiting
      // on a pump that has already stopped. Close it so it reconnects.
      closed = true
      deliver?.(null)
      session.close?.()
      socket.close()
    }
  })()

  socket.on('message', (raw) => {
    let msg
    try {
      msg = JSON.parse(raw.toString())
    } catch {
      return
    }

    if (msg.type === 'ask' && typeof msg.text === 'string') {
      /**
       * Queued behind any interrupt that is still settling.
       *
       * A barge-in is two messages in quick succession — interrupt, then the
       * new question — and session.interrupt() is asynchronous. Delivering the
       * question the instant it arrives means the agent can still be winding
       * down the previous turn, so its last tokens are emitted after the new
       * one has begun and land on the new turn's listener. Measured: ask "one",
       * interrupt, ask "two", and the answer to "two" comes back as "One."
       *
       * Waiting costs nothing when nothing is interrupting — the chain is an
       * already-resolved promise — and removes the cross-talk when there is.
       */
      const text = msg.text
      const id = typeof msg.id === 'string' ? msg.id : null
      const recv = performance.now()
      const mode = MODES.includes(msg.mode) ? msg.mode : DEFAULT_MODE
      const chosen = chooseProfile(mode, text, lastDeepAt, Date.now())
      if (chosen.profile === 'deep') lastDeepAt = Date.now()
      const profile = { ...PROFILES[chosen.profile], why: chosen.why }
      queuedAsks.add(id)
      // One at a time, in arrival order, from waiting through adoption: two
      // questions released by the same result must not both be adopted, or
      // the first one's answer streams under the second one's id.
      adopting = adopting.then(async () => {
        await settling
        const clear = await turns.clear()
        queuedAsks.delete(id)
        // The interface interrupted after sending it, so has stopped
        // listening for it: a newer question replaced it before it began.
        if (superseded.delete(id)) return
        if (!clear) {
          // Retire the stuck turn's tag, so whatever it emits later is
          // ignored rather than read as anyone's answer.
          answering = `abandoned-${id}`
          send({
            type: 'error',
            ask: id,
            message: 'The previous answer is still finishing and would not stop. Ask again in a moment.',
          })
          return
        }
        await applyProfile(profile)
        turns.adopt()
        answering = id
        speech.reset()
        startClock(recv, profile)
        if (deliver) {
          const resolve = deliver
          deliver = null
          resolve(text)
        } else {
          inbox.push(text)
        }
      })
    }

    if (msg.type === 'reply' && typeof msg.id === 'string') {
      const slot = waiting.get(msg.id)
      if (slot) {
        waiting.delete(msg.id)
        clearTimeout(slot.timer)
        slot.resolve(msg)
      }
    }

    if (msg.type === 'interrupt') {
      // Questions still queued were cancelled by the interface along with the
      // turn in flight; the one it is about to send replaces them.
      for (const q of queuedAsks) superseded.add(q)
      // Held so the next question can wait for it rather than racing it.
      turns.interrupted()
      const stopped = turns.finished()
      // The settle cap runs from the request, not from interrupt() settling:
      // an interrupt that never resolves must not hold the next question.
      Promise.resolve(session.interrupt?.()).catch(() => {})
      settling = Promise.race([stopped, new Promise((r) => setTimeout(r, SETTLE_CAP_MS))])
        // Still running if it has not reported: the next question then waits
        // in turns.clear(), on the short stop cap rather than the tail cap.
        .then(() => {})
    }
  })

  socket.on('close', () => {
    console.log('[jarvis] client disconnected')
    closed = true
    deliver?.(null)
    session.close?.()
  })
})
