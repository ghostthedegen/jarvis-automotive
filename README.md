# J.A.R.V.I.S.

A browser voice assistant with an Iron Man holographic interface. Say
**"Hey Jarvis"**, he wakes, listens, and does real things through your tools —
searches the web, generates images, drives your phone, reads your mail. The face
is a web page (React + Vite + Three.js + custom GLSL). The brain is Claude Code,
run headless as a library.

**The only subscription you need is Claude Code.** No API keys, no OpenAI
account, no cloud bill — the brain runs on your existing Claude Code login, and
the heavy work (the model itself) runs on Anthropic's servers, so even a low-end
laptop only has to draw the interface. **ElevenLabs is an optional add-on** that
gives JARVIS a much better voice and sharper hearing; without it he speaks and
listens through the browser's own speech, and everything still works.

---

## Requirements

**In one line:** a Claude Code subscription, plus two free things every computer
can have — Node.js and Chrome. That's the whole list.

- **Claude Code, installed and logged in** — this is the only account you need.
  Install it with the official method — `npm install -g @anthropic-ai/claude-code`,
  or the platform installer at <https://docs.claude.com/en/docs/claude-code> —
  then run `claude` once and complete login. The bridge reuses that login. **No
  API key**, and usage is billed to your existing Claude account.
- **Node.js 20 or newer** — free, one installer from <https://nodejs.org>. This
  is a Node web app, so it is the one unavoidable tool.
- **Google Chrome or Microsoft Edge**, in a **real browser window** — not an
  embedded preview pane. Preview panes (including the one inside editors and
  Claude Code) block microphone access, so the page loads and looks right but
  never hears you. JARVIS also needs WebGL, which these browsers provide.
- **Optional: an ElevenLabs API key** — a good add-on, not a requirement. It
  gives a better voice and sharper transcription; the free tier is plenty for a
  demo. Without it, everything runs on the browser's own speech.

Run `npm run setup` after cloning and it checks all of this for you, in plain
language.

---

## Quick start

First, install, then start it:

```bash
npm install
npm start          # runs the brain and the face together
```

Then open the URL it prints (http://localhost:5173) in **Chrome**, click **INITIALISE**, and say **“Hey Jarvis”**.

Prefer two terminals? Run them separately instead:

```bash
npm install
```

Terminal 1 — the brain:

```bash
npm run bridge
```

Terminal 2 — the face:

```bash
npm run dev
```

Then open the app in a **real Chrome or Edge window**:

```bash
open http://localhost:5173
```

Click **INITIALISE**, allow the microphone when asked, and say **"Hey Jarvis"**.

> It has to be a real browser window. Embedded preview panes block the
> microphone, so JARVIS will look perfectly alive and simply never respond.

---

## Windows desktop app

JARVIS also runs as a Windows desktop app — its own window, icon and taskbar
button, no Chrome. From WSL:

```bash
npm run desktop:pack && npm run desktop:install-dev   # "JARVIS (Dev)" on your Desktop
```

The development build starts the bridge in WSL for you on your Claude Code
login. Chrome's speech recognition does not exist in Electron, so the desktop
app transcribes on-device instead (no key, nothing leaves the PC). The
standalone installer (`npm run desktop:installer`) does not include the brain
yet. See [desktop/README.md](desktop/README.md) for what works, what still
depends on WSL, and the plan for a production backend.

**Always Ready** (optional, off by default): say *"Hey Jarvis"* or *"Hi
Jarvis"* and JARVIS opens even with its window closed. It sits in the
notification area, can start with Windows, and uses Windows' own offline
speech recogniser. No audio is recorded or sent anywhere. Details,
measured accuracy and limits:
[desktop/README.md](desktop/README.md#always-ready-hey-jarvis-with-the-window-closed).

## How it works

JARVIS is two processes. The browser is the face and the voice; the bridge is
the brain and the hands.

```
  ┌─ browser (the face) ───────────────┐        ┌─ bridge (the brain) ─────────────┐
  │  "Hey Jarvis" wake word            │        │  Node · bridge/server.mjs        │
  │  local VAD  →  speech to text      │   ws   │  Claude Agent SDK                │
  │  reactor UI (Three.js + GLSL)      │◄─────► │   = Claude Code, headless        │
  │  text to speech                    │  8787  │  spawns your MCP servers         │
  │  heads-up display                  │        │  permission gate (decideTool)    │
  └────────────────────────────────────┘        └──────────────────────────────────┘
```

Everything you see and hear happens in the browser. The bridge is a single Node
process (`bridge/server.mjs`) that runs the **Claude Agent SDK**
(`@anthropic-ai/claude-agent-sdk`) — this spawns the real `claude` CLI as a child
process, so **the brain literally is Claude Code, headless.** They talk over a
WebSocket (plus a few HTTP endpoints) on `ws://localhost:8787`.

**Why a bridge at all?** A browser tab cannot spawn the local stdio MCP servers —
`higgsfield`, `elevenlabs`, `android`, `playwright`, `exa`, `serper`, and the
rest. The bridge can. And because it is the Agent SDK, it authenticates off your
existing Claude Code login: no API key, billed to that same Claude account.

**The model.** `claude-opus-5` by default, in one of two profiles chosen with
the **Reasoning** control beside the conversation timeout:

- **Deep Diagnostics** runs at effort `high` (`JARVIS_EFFORT`): the full
  reasoning every question used to get.
- **Fast** runs the same model at effort `low`.
- **Auto** (the default) uses Deep for fault codes, symptoms and the follow-ups
  to them, and Fast for everything else.

Override with `JARVIS_MODEL`, `JARVIS_EFFORT` and the `JARVIS_FAST_*` /
`JARVIS_DEEP_*` variables. On startup the bridge prints its choice, e.g.
`[jarvis] mode auto · fast claude-opus-5 at low · deep claude-opus-5 at high`.
A plain "open eBay UK" or "search eBay for brake pads" is handled in the
browser from the same fixed table of sites, with no model call.

**Where the time goes.** Press **D** for the diagnostics panel: its LATENCY
section breaks the last turn into silence wait, transcription, bridge queue,
API first byte, reasoning and tools, text on screen and first sound. The bridge
prints the same per turn (`[jarvis] timing …`); set `JARVIS_TIMING_TRACE=1` for
every model event with its offset.

### The voice pipeline

The loop is designed so that nothing silently dies and JARVIS never mistakes his
own voice for yours.

- **Detection is local.** An energy-based voice-activity detector
  (`src/lib/vad.ts`) decides when you are speaking. It is instant and cannot
  quietly fail.
- **Only "Hi Jarvis" interrupts him.** While he is thinking or speaking, the
  microphone stays open but listens for that one phrase and ignores everything
  else, including his own voice through the speakers, "Hey Jarvis", his name on
  its own, and background noise. Typing while he speaks does not cut him off: the
  message is sent when he finishes. Escape and the talk button (or Space) still
  stop him on purpose.
- **Transcription has two tiers, chosen automatically at boot.** The browser asks
  the bridge `/health` and picks the best available:
  - **ElevenLabs key present** → ElevenLabs Scribe, via the bridge `/stt` endpoint.
  - **Nothing configured** → the browser's own `SpeechRecognition` (Chrome/Edge),
    guarded by a heartbeat so it recovers when Chrome throttles it.
- **Speaking** uses the **ElevenLabs voice when a key is present**, and the
  browser's `speechSynthesis` otherwise. If a cloud call fails it falls back to
  the browser voice, and if the OS voice itself is broken it latches over to the
  cloud voice.

So it works with no keys and auto-upgrades when a key appears — there is no flag
to set. Capability detection lives in `src/lib/capabilities.ts`, which probes the
bridge's `GET /health` (returning `{ ok, tts, stt }`, both tracking the
ElevenLabs key) once at boot and picks the engines.

---

## What JARVIS can do

Beyond answering, JARVIS reaches every MCP server in your Claude Code
configuration, and can drive his own interface.

### Your tools

Every server in your `~/.claude.json` is handed to the SDK explicitly. Depending
on what you have installed, that is roughly:

- **Web & search** — `exa`, `serper`, `serpapi`
- **Images & video** — `higgsfield`, `openrouter-image`, `palmier-pro`
- **Voice** — `elevenlabs`
- **Your phone** — `android`
- **The browser** — `playwright`

A few things you can say:

- *"What's happening in AI this week?"*
- *"Generate an image of the Mark VII suit."*
- *"Take a screenshot of my phone."*
- *"Open my GitHub notifications."*

> **Note on account connectors.** Servers you added through your **claude.ai
> account** are not stored on disk, so the bridge cannot see them — it works from
> the servers in `~/.claude.json` (about 14), not the claude.ai ones.

### JARVIS controls the interface

He drives the UI through MCP tools the bridge exposes:

- `ui_theme` — accent, background, per-phase colours
- `ui_reactor` — colour, scale, intensity, spin, and style (`ring` | `sphere` | `wire`), visibility
- `ui_orbit` — put images in orbit around the reactor
- `ui_chrome` — show or hide rails, transcript, badges
- `ui_effect` — `glitch` | `pulse` | `scan` | `shake` | `flash`
- `ui_screen` — clear
- `ui_reset` — back to defaults

So *"make it red, hide the systems list, put that render in orbit"* is a spoken
command.

### The heads-up display

JARVIS authors panels with a `display` tool against a fixed `.hud-*` design
system. The browser sanitises the markup (DOMPurify, a class allowlist and a
strict CSP) before rendering. Rich media works — images, `<video>`, and
YouTube/Vimeo embeds. Remote images and video are fetched **server-side** through
the bridge (`/img` and `/media`, both SSRF-guarded), so hotlink-blocked news
thumbnails still appear and the page never beacons your IP to a host the model
chose.

### Diagnostic scan import (XTOOL PDF / CSV)

**Vehicle Diagnostics** (top tab, side nav, or the *Import XTOOL* quick tool)
reads a scan tool's PDF or CSV export into fault codes, readings and vehicle
details. Each value keeps its unit as printed and a reference to the page/line
or row it came from. Anything that could not be read is listed as an extraction
note rather than filled in.

- **Ask about it.** While a case is open, every question you ask carries a
  redacted copy of the scan (see `src/lib/scan/context.ts`). *Analyse with
  JARVIS* asks for a ranked analysis on a blade. Questions and answers are saved
  with the case.
- **Review.** Technician notes, test results and findings
  (suspected / confirmed / ruled out). A finding can only be confirmed with
  recorded evidence.
- **Customer report.** A draft built from the case by template, not by the
  model. It lists reported codes and only the findings you confirmed.
- **Live Data.** A CSV recording (a time column plus sensor channels) is kept
  sample by sample and graphed: one panel per unit on a shared time axis,
  requested vs actual overlaid, drag to zoom, a table view. The analysis
  (`src/lib/scan/analysis.ts`) finds rises and drops, single-sample spikes,
  trends, missing samples, timing gaps, and sustained deviations of actual from
  requested, each with the rule it used and the CSV rows. Those figures and the
  samples go to Claude with the question; they are measured patterns, not
  confirmed faults. *Add recording to this case* attaches a further CSV of the
  same vehicle (a different VIN is refused). See
  [docs/live-data-csv.md](docs/live-data-csv.md) for the formats read and what a
  real XTOOL export still has to be checked against.
- **Saved cases** live in this browser's local storage, grouped by VIN (or
  registration) and linked to the conversations they were discussed in. The
  original file is not stored.
- **Privacy.** Files are parsed in the browser. Customer name, phone, email,
  address and registration are never sent to Claude. The VIN goes with its
  serial masked, and notes are scrubbed of the same details.

The layout parser is heuristic: no real IP919 Pro export has been tested yet.
`public/samples/` holds labelled sample files for a fictitious vehicle. The
sample PDF is generated by `scripts/make-sample-pdf.mjs`. Scanned or photo PDFs
(no text layer) are refused; OCR is not supported.

### Garage Records (customers, vehicles, purchases in Excel)

Say *"Add a new customer called James Wilson"*, *"Add a 2018 Ford Focus to
James Wilson's vehicles"*, *"Update this vehicle's mileage to 87,000"* or
upload a purchase receipt, and JARVIS shows exactly what would change in the
**Garage Records** section; nothing is written until you confirm. Records are
kept in an `.xlsx` workbook on this computer (import your own, export a copy
for Excel), with a backup before every change, an activity log, duplicate
detection and reversal. Receipts (PDF or photo) are read locally, never sent
to the AI. Details, safety rules and the CRM plan:
[docs/garage-records.md](docs/garage-records.md).

### Diagnostic answers, detail and Voice Response

A diagnostic question gets a short spoken summary followed by a written answer.
The written answer covers the vehicle, the reported codes, the evidence
(freeze frame and live data), causes ranked by evidence, tests in order,
expected results (only when a source gives them), how to read the results,
missing information, references and the suspected/confirmed status. Each
point is labelled `[Scanner p2 L9]`, `[Mechanic]`, `[Reference: …]`,
`[Interpretation]` or `[Missing]`. Ordinary conversation stays short.
Both backends use the same rules, from `src/lib/prompts/diagnostic-answers.md`.

- **Answer Detail** (under the composer): Quick, Professional (the default)
  or Deep Analysis. Say or type "more detail" to get a Deep Analysis of the
  last answer without repeating the question.
- **Voice Response**: when on, only the summary is spoken and the full
  answer is shown. Say "read the full answer aloud", or use the button under
  the answer, to hear all of it. When off, nothing is spoken or queued. The
  full answer is still shown, and typing and the microphone keep working.
- The scan context sent with each question lists what the case holds:
  scanner data, technician data, and what is missing (e.g. a live-data CSV
  when a PDF has no readings). The same list appears on the Findings tab.

`npx tsx scripts/eval-answers.ts` (with the bridge running) checks answer
quality. It runs the labelled sample cases in `evals/cases/` (complete,
codes-only, bare code, no scan), checks each answer automatically for
invented codes or values, part replacement without a test, missing
structure, and the voice split, and writes every answer in full to
`evals/results/latest.md`.

---

## Controls

| Key / phrase | Does |
|---|---|
| **"Hey Jarvis"** | Wake him |
| **Space** | Talk without the wake word |
| Just speak | Interrupt him mid-sentence (barge-in) |
| **V** | Cycle the browser voice |
| **Escape** | Stand down |
| **D** | Live diagnostics panel |
| **T** | One-line audio self-test |

---

## The boot sequence

Power-up plays a four-beat Iron Man start-up (`src/ui/Boot.tsx`): an
"INITIATING SYSTEM" status bar with a segmented progress bar and boot log; then
concentric reticle rings resolving into "J.A.R.V.I.S"; then a suit schematic;
then the triangular arc reactor lighting up, with the opening music under it
and JARVIS's spoken greeting in his one offline voice
(`public/audio/intro-*.wav`).

---

## Configuration

Everything is optional in bridge mode. Frontend settings live in `.env.local`
(copy `.env.example`); bridge settings are environment variables.

### Bridge

| Variable | Default | Effect |
|---|---|---|
| `JARVIS_BRIDGE_PORT` | `8787` | Port for the WebSocket + HTTP endpoints |
| `JARVIS_MODEL` | `claude-opus-5` | Model to run |
| `JARVIS_EFFORT` | `high` | Reasoning effort for Deep Diagnostics |
| `JARVIS_MODE` | `auto` | Fallback mode when the client sends none: `auto`, `fast`, `deep` |
| `JARVIS_FAST_MODEL` / `JARVIS_FAST_EFFORT` | model / `low` | The Fast profile |
| `JARVIS_DEEP_MODEL` / `JARVIS_DEEP_EFFORT` | model / effort | The Deep Diagnostics profile |
| `JARVIS_TOOL_SEARCH` | `false` | `auto` defers tool schemas behind ToolSearch (large MCP configs) |
| `JARVIS_CLAUDEAI_CONNECTORS` | off | `1` lets your claude.ai account connectors in |
| `JARVIS_TIMING_TRACE` | off | `1` logs every model event of a turn with its timing |
| `JARVIS_ALLOW_WRITES` | off | `1` allows effectful tools (see below) |
| `JARVIS_ALLOWED_ORIGINS` | local dev | Extra WebSocket origins to accept |
| `JARVIS_ALLOW_NO_ORIGIN` | off | Accept connections with no `Origin` header |
| `JARVIS_FILE_ROOTS` | — | Roots the `/file` endpoint may serve from |
| `JARVIS_VOICE_ID` | — | ElevenLabs voice id |
| `ELEVENLABS_API_KEY` | — | Optional; enables the ElevenLabs voice + Scribe |

### Frontend (`.env.local`)

| Variable | Effect |
|---|---|
| `VITE_BACKEND` | `bridge` (default) or `direct` |
| `VITE_BRIDGE_URL` | Where to reach the bridge |
| `VITE_TTS_ENGINE` | `system` or `kokoro` |
| `VITE_KOKORO_VOICE` | Voice for the Kokoro engine |
| `VITE_USE_ELEVENLABS` | Force the ElevenLabs voice on |
| `VITE_ANTHROPIC_API_KEY` | Direct mode only |

### Adding an ElevenLabs key

You do not have to touch a flag. Either:

- Set `ELEVENLABS_API_KEY` on the bridge before starting it, **or**
- Add the key to your `elevenlabs` MCP server's env in `~/.claude.json` — the
  bridge reads it from there too.

Either way, `/health` starts reporting the capability, the browser picks it up on
the next boot, and both the voice and transcription upgrade automatically.

---

## Enabling actions

The tool gate starts **read-only**. Search, generation and lookups run freely;
anything effectful — send, tap, delete, install, pay — is denied. Voice is a poor
interface for a confirmation dialog, so the decision is made ahead of time in
`decideTool()` in `bridge/server.mjs`, not at the moment of use. The bridge sets
`settingSources: []`, which makes its own gate the only authority — filesystem
settings and any global `bypassPermissions` cannot override it.

To allow effectful tools (phone, browser driving, sending), run the bridge this
way instead:

```bash
npm run bridge:writes
```

> Read `decideTool()` before you do. *"Hey Jarvis, clean up my downloads folder"*
> means something rather different with writes enabled.

---

## Troubleshooting

**I can't hear him, or he can't hear me.** Press **D** for the diagnostics panel
— it states plainly whether he is hearing you and whether he is producing sound.
Press **T** for a one-line audio self-test.

**No voice at all.** You must be in **Chrome or Edge**, in a **real browser
window** (not an embedded preview), and you must have **allowed the microphone**.

**Bridge not reachable.** Check that `npm run bridge` is still running in its
terminal, and that nothing else is holding port `8787`.

---

## Security

All of this lives in `bridge/server.mjs`:

- The WebSocket accepts only local dev origins (add more with
  `JARVIS_ALLOWED_ORIGINS`).
- `/file`, `/img` and `/media` validate the scheme, confine to allowed roots,
  resolve the real path, and refuse private and loopback addresses (SSRF guard).
- The tool gate (`decideTool`) is default-deny for effectful MCP tools.
- A strict CSP in `index.html`; model-authored panel HTML is sanitised.

---

## Credits & licence

MIT.

The boot sound and any tracks in `public/audio/` ship with the project for the
demo. If you go on to monetise something built on this, clearing the rights to
that audio is your responsibility.
