# JARVIS Automotive — Windows desktop app

The existing JARVIS interface, unchanged, in its own Windows window: its own
icon, taskbar button, Start-menu entry and installer. No Chrome. This folder is
the Electron shell around it.

There are **two builds**, and they are not the same product:

| | Development build (`JARVIS (Dev)`) | Standalone installer (`JARVIS-Automotive-Setup-x.y.z.exe`) |
|---|---|---|
| Window, icon, taskbar, shortcuts | yes | yes |
| Interface (reactor, panels, PDF/CSV import, history, voice UI) | yes, bundled | yes, bundled |
| Voice input (on-device speech recognition) | yes | yes |
| Voice output (Windows voices, e.g. Microsoft George) | yes | yes |
| The brain (bridge + Claude) | **started for you in WSL**, on your Claude Code login | **inside the app** — the bridge, bundled, runs as JARVIS.exe's own utility process and answers with the **Claude API** through the JARVIS AI service (see below) |
| Needs WSL / Node / Claude Code on the PC | yes | **no** — but answers need an AI service address and this PC's credential; without them every question gets "AI is not set up" and everything else works |
| Code signed | no | no |

The installer runs on its own. What it cannot do by itself is answer
questions: that needs the hosted JARVIS AI service, which does not exist yet
(see "The production backend" at the end).

## Commands (run in WSL, from the repo)

```bash
npm run desktop:pack          # build the interface + release/win-unpacked/JARVIS.exe
npm run desktop:install-dev   # copy it to %LOCALAPPDATA%\Programs\JARVIS-Dev,
                              # point it at this checkout's bridge, add shortcuts
                              # (refuses a build that is not JARVIS, has an update
                              # channel, or is older than the checked-out source)
npm run desktop:selftest      # launch it on Windows, run the checks, print a report
npm run desktop:standalone-test # packaged app on Windows without WSL: fresh PC,
                              # AI service reachable (a local stand-in), AI down
npm run desktop:installer     # pack + build release/JARVIS-Automotive-Setup-<v>.exe
npm run desktop:dev           # Linux Electron under WSLg, for quick shell work
npm run desktop:icon          # re-render desktop/build/icon.* from icon.svg
```

`desktop:install-dev -- --writes` lets the bridge take real actions
(`JARVIS_ALLOW_WRITES=1`), exactly like `npm start -- --writes`.

The browser workflow (`npm start`, open Chrome) is untouched and still works.

## How it fits together

```
Windows                                         WSL (development only)
┌──────────────────────────────────────────┐    ┌──────────────────────────┐
│ JARVIS.exe (Electron main: desktop/main) │    │ node bridge/server.mjs   │
│  - serves dist/ on app://jarvis          │    │  Claude Agent SDK        │
│  - permissions, navigation, logs         │──► │  (your Claude Code login)│
│  - supervises the bridge (lib/bridge)    │wsl │  MCP tools, web, /stt    │
│                                          │.exe│                          │
│ Renderer (sandboxed, context-isolated)   │    │ listens on 127.0.0.1:8787│
│  the existing React/Three.js interface   │◄──►│ (WS + HTTP, origin       │
│  + on-device speech (worker, WASM)       │ ws │  app://jarvis allowed)   │
└──────────────────────────────────────────┘    └──────────────────────────┘
```

* **Serving.** `dist/` is served from a privileged `app://jarvis` scheme — not
  `file://` (which makes every local file same-origin) and not a localhost HTTP
  server (which any other program could browse). The bridge accepts this
  origin; no web page can claim it.
* **Bridge lifecycle (`lib/bridge.cjs`).** On launch: probe `/health`. If a
  bridge is already running (e.g. your own `npm start`) it is reused and left
  alone on quit. Otherwise, in `wsl` mode, it is started through `wsl.exe`
  with node's absolute path (nvm is not on a non-interactive PATH), bound to
  127.0.0.1, with `JARVIS_EXIT_WITH_STDIN=1` — the bridge exits when the app's
  pipe closes, so quitting, crashing or killing the app never leaves an orphan
  holding port 8787. Restarted up to three times if it dies. Config:
  `lib/config.cjs`.
* **Bridge address.** The shell passes the configured bridge URL to the page,
  so both use the same one. Keep it on port 8787: the page CSP (index.html)
  only allows HTTP to the bridge on 8787, so another port would need the CSP
  widened too.
* **Startup/shutdown.** One instance (`requestSingleInstanceLock`; a second
  launch focuses the first). The bridge starts in parallel with the window —
  the ten-second boot sequence covers a cold WSL start. On quit the bridge is
  stopped first (stdin closed, killed after 3 s), then the app exits.
* **Logs.** `%APPDATA%\JARVIS\logs\main.log` (shell), `bridge.log` (bridge
  stdout/stderr), `renderer.log` (page warnings/errors and `[jarvis]` lines).
  Each rotates once at 5 MB.
* **Errors.** A crashed renderer is reloaded (twice), then a dialog names the
  log folder. Uncaught main-process errors are logged, not fatal. A missing
  dev server gets a dialog. Bridge failures are logged and the interface's
  existing "offline" state shows them.
* **Shortcuts.** F11 fullscreen, Ctrl+R reload, Ctrl+Shift+I devtools (dev
  builds, or `JARVIS_DEVTOOLS=1`).

### Security settings

* `contextIsolation: true`, `sandbox: true`, `nodeIntegration: false`,
  `webSecurity: true`, no `<webview>`, no subframe Node.
* Preload exposes one frozen object, `window.jarvisDesktop`, with
  `openExternal(url)` and `log(level, message)` — two IPC channels, both
  re-validated in main against the sender's origin.
* Permissions: `media` (mic + camera), `clipboard-sanitized-write`,
  `fullscreen`, for `app://jarvis` only. Everything else is denied; framed
  sites (YouTube, bridge blades) cannot borrow them. Device (USB/HID/serial)
  permission is always denied.
* Navigation off the interface is blocked. `window.open` and links go to the
  default browser, http(s) only — no `file:`, no `ms-settings:`-style protocol
  handlers, no credentials in URLs.
* Path traversal on `app://` is refused (`resolveAsset`, unit-tested with
  encoded separators).
* Electron fuses (electron-builder.yml): RunAsNode, NODE_OPTIONS and
  `--inspect` disabled; asar integrity validation and asar-only loading on;
  `file://` extra privileges off; cookies encrypted. Verified in the binary.
* The page CSP (index.html) is unchanged and still applies.
* Rules are in `lib/security.cjs` and tested in `desktop.test.mjs`.

## Voice in the desktop app

Measured inside the packaged app on this machine (Windows 11, Electron 45) by
`npm run desktop:selftest`:

| Check | Result |
|---|---|
| Microphone (`getUserMedia`) | works — Realtek mic array, Opus `MediaRecorder` available |
| **Chrome Web Speech recognition** | **does not work** — `webkitSpeechRecognition` exists but every session fails with `error: network`. Electron ships without Google's speech service key. |
| Voice output (`speechSynthesis`) | works — 6 Windows voices incl. **Microsoft George / Hazel / Susan (en-GB)** |
| WebGPU | available |
| Bridge HTTP + WebSocket from `app://jarvis` | works |
| Full boot (INITIALISE → reactor → voice loop) | works — Voice Mode on, input engine `local`, running, no errors |

So voice **input** needed a replacement; voice **output**, wake-word handling,
barge-in and Voice Response did not.

### What replaced it

The ElevenLabs path already did voice-activity detection (VAD) locally and
sent each speech segment to a transcriber. That loop — wake word, "Hi Jarvis"
interruption, echo suppression, pause-tolerant endpointing — is now shared by
two transcribers:

* `scribe` — ElevenLabs Scribe via the bridge (needs `ELEVENLABS_API_KEY`).
* `local` — **on-device recognition** (transformers.js + ONNX Runtime WASM in
  a Web Worker; `src/lib/localStt.ts`, `sttWorker.ts`). No key, no per-use
  cost, audio never leaves the PC. The model downloads once from Hugging Face
  and is cached.

`auto` (default) picks Scribe when a key exists, Chrome's own recogniser in a
Chrome tab, and the local engine in the desktop app (`src/lib/inputEngine.ts`).
Wake words work the same way with every engine: segments are transcribed and
matched against "Hey/Hi Jarvis" (`turn.ts`).

Measured in the app, four phrases synthesised by Windows voices, inference per
segment:

| Model (backend) | Wake words | Long question | Accuracy on the 4 phrases | Download |
|---|---|---|---|---|
| **moonshine-base (wasm) — default** | 0.4–1.2 s | 2.0–3.5 s | 3/4 exact; "at idle" → "a title" | 64 MB |
| moonshine-base (webgpu) | 0.4–2.2 s | 2.3 s | same | 64 MB |
| whisper-tiny.en (wasm) | 2.1–3.8 s | 3.8 s | 4/4 exact | 42 MB |
| whisper-tiny.en (webgpu) | 1.2–4.7 s | 3.4 s | 4/4 exact | ~150 MB (fp32) |

Switch with `VITE_LOCAL_STT_MODEL` / `VITE_LOCAL_STT_DEVICE` (`.env.example`).
Synthetic speech is not a workshop: test with real voices, accents and
background noise before choosing. The first segment after launch also waits
for the model to load (~5–7 s, longer on the first-ever download).

**Known limits of the local engine**
* Slower than Chrome's streaming recogniser (which returns words while you
  speak). Expect 0.5–3.5 s after you stop before JARVIS reacts.
* Runs single-threaded WASM, because the page is not cross-origin isolated
  (enabling COOP/COEP would break the YouTube and bridge iframes). A native
  ONNX Runtime in a utility process would be roughly 2–3× faster (whisper-tiny
  measured 0.7–1.4 s on CPU in Node) — the best next step for latency.
* Standby transcribes every speech segment to look for the wake word. That
  costs CPU, not money; with Scribe it would cost money (see below).
* The model is fetched from huggingface.co on first use. For offline workshops,
  ship it inside the installer and point transformers.js at it
  (`env.localModelPath`).

### Alternatives, costs and licensing (checked October 2026; confirm before buying)

| Option | Type | Cost | Licence / terms | Notes |
|---|---|---|---|---|
| **Moonshine / Whisper via transformers.js** (current) | local | free | MIT (Moonshine, Whisper weights), Apache-2.0 (transformers.js, ONNX Runtime) | no key; bundled-model option for offline |
| whisper.cpp / faster-whisper as a native sidecar | local | free | MIT | fastest local option; adds a native binary to ship |
| ElevenLabs Scribe (already integrated) | cloud | ~$0.22/audio-hour batch, ~$0.39/h realtime ([pricing](https://elevenlabs.io/pricing/api)) | commercial API | best accuracy; key must stay on a server |
| Deepgram Nova-3 streaming | cloud | ~$0.0048–0.0077/min (~$0.29–0.46/h), sources disagree ([summary](https://www.activepieces.com/blog/deepgram-pricing-2026-per-minute-rates-and-add-ons)) | commercial API | true streaming, low latency |
| Azure AI Speech real-time | cloud | ~$1/hour standard ([pricing](https://azure.microsoft.com/pricing/details/cognitive-services/speech-services)) | commercial API | Windows-friendly SDK |
| Picovoice Porcupine (wake word) | local | **free tier reportedly ended 30 June 2026**; paid plans via sales ([forum](https://community.home-assistant.io/t/fyi-picovoice-confirmed-free-tier-accesskeys-will-stop-working-after-june-30-2026/1012744)) | proprietary | `config.ts` still names it; it is not wired in |

**Cloud cost warning for always-listening mode:** with a cloud transcriber,
every segment heard on standby is billed — a busy workshop could send hours a
day. Keep wake-word detection local and send only post-wake speech to the
cloud if you switch to one.

## Window, Exit and the Claude AI status

- **Full screen.** JARVIS opens full screen however it is started: the desktop
  shortcut, the tray, or "Hey Jarvis". Coming back from the tray is full screen
  again. **F11** switches between full screen and a window. It is not kiosk
  mode: Alt+Tab, the Windows key and the taskbar still work.
- **Exit JARVIS** (the power button at the top right, once powered up) quits
  completely: the window, the AI backend and the Always Ready listener all
  stop, and the microphone is released, so "Hey Jarvis" cannot reopen it until
  JARVIS is started again. If anything is unsaved, it asks first and names it.
  - **Close the window (✕) instead** to hide JARVIS in the tray. It keeps
    running, and listens for "Hey Jarvis" when Always Ready is on.
  - The tray menu's **Exit JARVIS** does the same as Exit.
- **The "Claude AI" status** reports two separate things: whether the AI
  backend is connected, and whether Claude can answer through it (the
  backend's `/health` `ai`). It reads:
  - **Online**: the backend is connected and Claude is set up.
  - **Not configured**: the backend is connected but there is no API key.
  - **Backend offline**: the backend is not reachable.
  - **Connecting**: the backend is still starting.
- **Settings → Claude AI** (desktop app only):
  - shows the backend state, the Claude provider and whether a key is stored;
  - takes an Anthropic API key, encrypted with Windows DPAPI for this user,
    never shown again and never logged;
  - **Test Connection** lists the models the key may use (`GET /v1/models`).
    That checks the key, the network and the service without asking Claude
    anything, so it is not billed.

  The development build (`JARVIS (Dev)`) answers with this PC's Claude Code
  login and needs no key. A stored key is what the standalone installer uses.

Why it said "Claude AI: Offline": the page dialled the backend once when it
powered up. A power-up by voice is instant, while the WSL backend takes 2–3 s
to start, so the first dial was refused and nothing retried. Claude was
answering throughout. The page now keeps dialling for up to 30 s while the app
starts the backend, and updates the status the moment it connects.

## Always Ready ("Hey Jarvis" with the window closed)

The ✕ always hides JARVIS in the notification area, with or without Always
Ready: the window, conversation and AI backend stay, so coming back is instant
and the loading screen does not replay. Only **Exit JARVIS** ends the program.

Always Ready is optional and **off until turned on** (tray icon → Settings…, or
Settings → Start JARVIS with Windows). With it on:

- While the window is hidden, the page lets go of the microphone and a small
  listener takes it. It hands back when the window returns, so only one of them
  listens at a time.
- Saying **"Hey Jarvis"** or **"Hi Jarvis"** brings JARVIS back and it answers
  "Yes, sir?". After a sign-in start there is no window yet, so the first wake
  opens one and plays the start-up sequence. A second window is never opened.
  **"Jarvis" on its own never wakes it.**
- The tray menu shows the listening status and has **Open JARVIS**,
  **Stop/Start Listening**, **Settings…** and **Exit JARVIS**. Exit JARVIS ends
  the listener and backend and releases the microphone.
- **Start JARVIS with Windows** adds a per-user sign-in entry (`HKCU\…\Run`, no
  administrator rights) that starts `JARVIS.exe --background`: tray only, with
  no window, no backend and no loading screen until it is asked for. Windows is
  the source of truth for the switch, so an entry disabled in Task Manager reads
  as off. `desktop:install-dev` turns it on once, at the development build's
  first run. An isolated test build uses an entry of its own.

### How it works

| Piece | What it does |
|---|---|
| `desktop/wake/JarvisWake.cs` → `resources/wake/JarvisWake.exe` | The listener: a 25 KB .NET Framework 4.8 program compiled at pack time with the `csc.exe` that ships with Windows. It uses **Windows' own on-device speech recogniser** (`Windows.Media.SpeechRecognition`, the OneCore engine) with a fixed list of phrases: the two wake phrases plus decoys such as "Jarvis", "Okay Jarvis", "Hey Travis" and "Hey Charlie". It falls back to the older SAPI desktop recogniser. It prints one JSON line per event and nothing else. |
| `desktop/lib/wake.cjs` | `createWakeListener`: runs exactly one listener and parses its lines. It acts only on "hey jarvis" or "hi jarvis", with a 4-second cooldown. It restarts a crashed listener with backoff and gives up after 6 crashes in 10 minutes. It pauses while the PC is locked or asleep, and the listener releases the microphone during a pause. |
| `desktop/lib/window-control.cjs` | What the ✕, the tray and the microphone hand-over do: tested without Electron. |
| `desktop/main.cjs` | Wires those to the real window, tray and listener; single instance, sign-in start and Exit JARVIS. |
| `desktop/always-ready.*` | The small settings window: status, the two switches, the privacy note, and a button for Windows' microphone settings. |
| `src/App.tsx` (`jarvis:wake`) | The page's side: from the ignition screen it powers up and then answers; from standby it answers at once. |

A wake is accepted only when all of these hold:
- the recogniser matched a wake phrase rather than a decoy;
- its confidence clears the threshold (OneCore 0.05 raw; SAPI 0.70, with each word at least 0.40);
- the phrase took no longer than 1.5 s (a sentence forced onto the phrase takes longer);
- the last wake was over 4 s ago.

**Windows behaviour the listener works around (measured here):** when another
program opens the microphone for voice or calls (JARVIS's own window does, and
Teams or Zoom would), Windows silently stops the audio stream of a recogniser
that was already listening and never restarts it. The listener watches its
capture stream in Windows' audio sessions. That stream runs in Windows'
`SpeechRuntime.exe` for OneCore, or in `JarvisWake.exe` for SAPI. When the
stream stops, the listener rebuilds itself, usually within 3–6 s.

### Privacy and security

- Audio is analysed in memory by Windows and dropped. Nothing is recorded,
  written or uploaded, and no audio goes to Claude because Always Ready is on.
  Only the wake phrases themselves are ever reported: other speech is not
  logged, not even as text.
- The recogniser is the on-device one. This PC has never accepted Windows'
  *online* speech recognition, and wake detection still works, so nothing is
  sent to Microsoft either.
- The listener respects **Settings → Privacy → Microphone**. If desktop apps
  are refused the microphone, it stops, says so in the tray and settings, and
  starts again by itself when access is allowed.
- Both processes run as the signed-in user (`asInvoker`, no elevation). Neither
  opens a network port. The listener's only channel is its stdin/stdout pipe
  to JARVIS, and it exits when that closes, so it can never outlive JARVIS.

### Measured on this PC (Windows 11, Realtek microphone array)

All voices are Windows text-to-speech voices, played through the laptop's own
speakers into its own microphone. That is a floor, not a verdict: a real
person in a real workshop will differ. Re-measure with the scripts below.

| Test | Result |
|---|---|
| Live microphone, 149 clips, OneCore as shipped (`wake-live-win.mjs` method) | **37/45** wake phrases (82%); **0/15** "Jarvis" alone; **1/39** sound-alikes ("Hi Charlie…" heard as "Hi Jarvis"); **0/50** ordinary sentences |
| Same clips, SAPI as shipped (the fallback) | 17/45 wake phrases (38%); 1/15, 0/39, 0/50 false |
| SAPI, file-based corpus of 522 clips (`wake-accuracy-win.mjs`) | clean audio: 115/135, 0 false out of 387; workshop noise at 10 dB SNR: 75/135, 7 false out of 387 |
| Packaged app end to end (`always-ready-test-win.mjs`, 29 Oct 2026) | **60/60 checks**: off by default; wake from the tray, with the window open and after a sign-in start; one window, one JARVIS, one listener; no wake from "Jarvis" alone or 20 workshop sentences; Stop/Start Listening; privacy switch refused and restored; listener killed and restarted; Quit Completely releases the microphone and port 8787; JARVIS killed leaves no orphan. Inside the app, wakes needed 1–3 attempts (two runs: at least 7 of 14 clips heard; a second clip inside the cooldown is ignored by design) |
| Idle in the tray, 60 s | JARVIS + listener: **0.06–0.07% of the 12-thread machine** (under 1% of one core), 390–430 MB working set. The listener: 0.5% of one core, 42–44 MB. Windows' `SpeechRuntime.exe`, which does the recognising: a further 0.7% of one core, 51 MB. |
| Window open (interface starting) | about 20% of the machine, ~830 MB (unchanged from before; the listener adds 2% of one core) |

### Commands

```bash
npm run desktop:always-ready-test   # packaged app, end to end (plays audio, ~15 min;
                                    # temporarily flips the microphone privacy switch
                                    # and the sign-in entry, restoring both)
npm run desktop:wake-accuracy       # file-based accuracy corpus (SAPI)
node desktop/scripts/wake-live-win.mjs   # through the real speakers and microphone
```

### Licensing and alternatives (checked October 2026)

| Engine | Cost | Licence | Why not (or why) |
|---|---|---|---|
| **Windows on-device recogniser (OneCore) + SAPI** (shipped) | free | part of Windows; no extra licence, no key | offline, nothing to download, 25 KB to ship |
| openWakeWord | free | code Apache-2.0, but the pretrained **`hey_jarvis` model is CC BY-NC-SA 4.0 (non-commercial)** | not usable in a commercial product without training our own model |
| sherpa-onnx keyword spotting | free | code Apache-2.0; the GigaSpeech-trained model's licence is unclear | needs a licence check and ~20 MB of native runtime and model |
| Picovoice Porcupine | free tier reportedly ended 30 June 2026; paid via sales | proprietary, needs an AccessKey | needs paid credentials, which this feature must not require without approval |

### Limits

- **Accuracy against noise is the weak point.** On this microphone about 4 in 5
  clean wake phrases are caught, so people will sometimes need to say it again.
  In loud workshop noise it will miss more often. A trained wake-word model
  would do better, but every option is either non-commercial or paid (see the
  table above).
- Measured with synthetic voices through the laptop's speakers, not with real
  people or accents.
- It needs an English (en-GB or en-US) speech recogniser in Windows. Without
  one, the tray says "unavailable".
- Lock and sleep pausing is covered by unit tests and wired to Electron's
  `powerMonitor`, but has not been exercised by locking this PC during a test.
- Windows may refuse to bring a window to the foreground when another app has
  focus. JARVIS briefly sets itself always-on-top to get round this, and the
  window and its sound appear either way.
- `JarvisWake.exe` is not code-signed (nor is JARVIS.exe), so SmartScreen and
  some antivirus tools may question it.

## The production backend (what makes the installer standalone)

The development build's brain is `bridge/server.mjs` on the **Claude Agent SDK
and the developer's Claude Code login**. That stays development-only: the Agent
SDK docs say "Unless previously approved, Anthropic does not allow third party
developers to offer claude.ai login or rate limits for their products, including
agents built on the Claude Agent SDK", and a garage PC has no Claude Code anyway.
A client PC must also never hold the organisation's Anthropic API key: anything
in an install can be extracted.

What a standalone install runs instead (`bridge.mode: "embedded"`, the default):

```
Garage PC (Windows only)                               Your server (to build)
┌──────────────────────────────────────────────┐       ┌───────────────────────────┐
│ JARVIS.exe main: window, garage records, IPC │       │ JARVIS AI service (https) │
│  ├ credential store (DPAPI, lib/credentials) │       │  - checks the garage's    │
│  └ utility process: bundled bridge           │ https │    token (revocable)      │
│     127.0.0.1:8787, key per launch           │──────►│  - per-garage limits/caps │
│     provider "anthropic" (bridge/providers)  │Bearer │  - holds the Anthropic API│
│     JARVIS tools in process, no shell/files  │ token │    key, forwards to the   │
└──────────────────────────────────────────────┘       │    Claude Messages API    │
                                                       └───────────────────────────┘
```

* **Provider interface** (`bridge/providers/index.mjs`): `claude-code` (dev,
  the default for `npm start`), `anthropic` (Claude API), `none`. The
  `anthropic` provider (`anthropic.mjs`) answers the same `query()` contract
  as the Agent SDK, so the socket protocol, turn gate, speech and every JARVIS
  tool are unchanged. Web search/fetch become the API's server tools; there is
  no shell, no file access and no developer MCP server.
* **Credentials.** Never in the installer. Each PC stores its own, encrypted
  with Windows DPAPI under the signed-in user (`%APPDATA%\JARVIS\ai-credential.json`).
  Until a sign-in screen exists, provide it once by starting JARVIS with
  `JARVIS_AI_TOKEN` set (a per-installation service token); it is encrypted and
  removed from the environment. `JARVIS_AI_API_KEY` (an Anthropic API key sent
  straight to the Claude API) is for a developer testing on their own PC only.
  The credential reaches the backend over the utility-process port, never
  through the environment, argv or a log.
* **Service address.** `ai.baseUrl` in `jarvis-desktop.json` (https only). A
  service token is never sent anywhere else.
* **Errors.** Each failure (not set up, bad credential, forbidden, rate limited,
  service trouble, no internet, timeout) is one plain spoken sentence that says
  garage records still work (`bridge/providers/errors.mjs`).
* **Local exposure.** One listening socket, 127.0.0.1:8787. The agent socket
  also needs the per-launch key (offered as a WebSocket subprotocol, so it is in
  no URL), because the Origin check cannot stop another local program. A taken
  port ends the backend with status 78 and a plain message, not a restart
  loop. The backend is a child of the app and ends with it.
* **Testing without paying.** `bridge/providers/fake-claude.mjs` speaks the
  Messages API's streaming format. `npm test` runs the real bridge against it;
  `npm run desktop:standalone-test` runs the packaged app on Windows against it
  (fresh PC, service reachable, service down), sampling processes and ports.
  Neither produces or proves a real Claude answer.

Still to build before garages use it:

1. **The JARVIS AI service**: HTTPS, authenticates installation tokens, per-garage
   rate limits and spend caps, an audit log, and forwards streaming
   `POST /v1/messages` to the Claude API with your organisation's API key from
   a secret manager. Anthropic's Commercial Terms apply; usage is billed per
   token to that API account.
2. **Sign-in / activation** in the app instead of the environment variable
   (device or PKCE flow in the system browser, short-lived tokens).
3. **Distribution**: code signing (unsigned installers trigger SmartScreen),
   the update feed, the speech model bundled for offline first run, crash
   reporting.

The development build is unchanged: WSL mode, your Claude Code login.

## Building on this machine — what was non-obvious

* Packaging for Windows works from Linux, but electron-builder's icon/version
  stamping (rcedit) and its NSIS step both need Wine. `scripts/after-pack.cjs`
  stamps the icon and version with `resedit` (pure JS) instead, and
  `scripts/installer-win.mjs` runs the NSIS step natively on Windows under an
  unmodified Electron acting as Node. On a Windows machine with Node, plain
  `npx electron-builder --win` replaces both.
* The repo is in the `Ubuntu-24.04` distro, which is not the WSL default; the
  dev config names the distro explicitly.
* WSL2's localhost forwarding reaches a bridge bound to 127.0.0.1 from Windows
  (`127.0.0.1` and `localhost` both verified).
* The dev build and an installed production build share `%APPDATA%\JARVIS`
  (settings, history, logs).

## JARVIS's voice

One voice, generated on this PC: Kokoro-82M, speaker `bm_george`, in its own
utility process on the native ONNX runtime (`desktop/voice-engine/`, controlled
by `desktop/lib/voice.cjs`). `desktop/scripts/bundle-voice.mjs` assembles it at
package time, pinned by revision and SHA-256; the model and runtime go in
`resources\voice`, with licences in `THIRD-PARTY-NOTICES.txt` and `licenses\`.
The engine process blocks its own network access. If it fails, the Windows
voice speaks until JARVIS next starts.
