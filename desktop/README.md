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
| The brain (bridge + Claude) | **started for you in WSL**, on your Claude Code login | **not included** — looks for a bridge at 127.0.0.1:8787 and says "offline" if there is none |
| Needs WSL / Node / Claude Code on the PC | yes | no to run the window; yes for answers, until the production backend exists |
| Code signed | no | no |

The installer is a real, installable Windows build of everything *except* the
brain. Making it independent of WSL and Claude Code is the production backend
work described at the end.

## Commands (run in WSL, from the repo)

```bash
npm run desktop:pack          # build the interface + release/win-unpacked/JARVIS.exe
npm run desktop:install-dev   # copy it to %LOCALAPPDATA%\Programs\JARVIS-Dev,
                              # point it at this checkout's bridge, add shortcuts
                              # (refuses a build that is not JARVIS, has an update
                              # channel, or is older than the checked-out source)
npm run desktop:selftest      # launch it on Windows, run the checks, print a report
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

## The production backend (what makes the installer standalone)

Today the brain is `bridge/server.mjs` running the **Claude Agent SDK on the
developer's Claude Code login**. That is fine for development and must not ship:
a client PC has no Claude Code, no WSL, and must never hold an Anthropic API
key (it would be extractable from the install).

Plan:

1. **Hosted JARVIS API** (your server, not the client): holds the Anthropic API
   key in a secret manager, runs the agent loop with the Claude API (or the
   Agent SDK authenticated with an API key), and exposes the same WebSocket
   frame protocol the interface already speaks (`src/lib/bridge.ts`), so the
   interface needs no rewrite. Per-user/per-workshop auth, rate limits, spend
   caps, audit log of tool calls.
2. **Tools move with it.** Web search/fetch become server-side tools; the
   interface tools (`display`, `ui`, `show_visuals`, `open_website`, camera)
   already round-trip over the socket and keep working. Local-machine tools
   (Chrome extension, shell, phone) stay development-only.
3. **Client auth.** Sign-in through the system browser (OAuth device or PKCE
   flow), refresh token stored with Electron `safeStorage` (Windows DPAPI),
   short-lived access token on the socket. The bridge's origin check is
   replaced by real authentication.
4. **Local services in the app.** Anything that must stay on the PC (speech
   proxy, image/page proxy, `/file`) runs as an Electron `utilityProcess`
   (works with the RunAsNode fuse off), bound to 127.0.0.1 with a per-launch
   secret — the `embedded` mode slot in `lib/bridge.cjs`.
5. **Distribution.** Code-signing certificate (unsigned installers trigger
   SmartScreen), auto-update (electron-updater + a release feed), the speech
   model bundled for offline first run, crash reporting.

Until (1) exists, the development build is the way to use JARVIS with Claude,
and it keeps using your Claude Code connection exactly as before.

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
