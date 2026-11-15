# Voice 3B

JARVIS's one voice. Approved by the owner in the voice lab (phase 2b, 2026-11-13).

How it is made, per piece of text (`desktop/voice-engine/engine.cjs`):

1. **Kokoro-82M, speaker `bm_george`** (Apache-2.0) says the piece in British
   English at the pace the page asks for (`src/lib/delivery.ts`). This gives the
   words, the accent and the rhythm.
2. **`tokenizer.onnx`** turns that 24 kHz audio into S3 speech tokens (it
   resamples to 16 kHz inside the graph). Three silence tokens (4299) are added.
3. **`flow.onnx`** (Chatterbox Nano's S3Gen, meanflow, two steps) turns the
   tokens into a mel spectrogram in Voice 3's voice. Voice 3's conditioning
   (250 prompt tokens, prompt mel, speaker embedding) is baked into the graph;
   no reference audio ships.
4. **`hift.onnx`** (HiFT vocoder) turns the mel into 24 kHz audio.
5. The engine applies Voice 3B's fixed gain (+5.6 dB, peak cap 0.89; the lab files measured 1.3 dB louder than +4.3 gave) and trims
   the silence (-45 dB, 25 ms lead, 60 ms tail, 5 ms fades). Pauses between
   pieces are the speech queue's (`src/lib/tts.ts`).

Differences from the lab pipeline, on purpose:

- No Perth watermark (the lab's Chatterbox adds one; it is not part of the voice).
- The tokenizer resamples with a fixed FIR filter in the graph instead of soxr:
  92–97% of tokens agree with the lab's on test clips; the audio is not
  distinguishable in the checks run.

## Reproducing the files

The source is Chatterbox at commit `ab55923` (Nano) with the model
`ResembleAI/chatterbox-nano` revision `71ccd1d`, MIT (`licenses/chatterbox-LICENSE.txt`).
Voice 3's conditioning comes from `ref-F.wav`, made in the voice lab from
JARVIS's own synthetic voice (Variant D): no recording of a person.

```
python -I export_3b.py  --model=<model-71ccd1d> --ref=<ref-F.wav> --out=<onnx-3b> --clips=<Kokoro D clips, comma-separated>
python -I make_golden.py --onnx=<onnx-3b> --clip=<a Kokoro clip>   (seed 20261113)
```

`make_golden.py` writes `voice3b.json` and the `golden-*.bin` files: fixed inputs
and the CPU's answers. On load the engine runs them on each graphics device and
uses that device only if its answer matches (mel within 0.01, audio ≥ 60 dB SNR)
and is fast enough; otherwise the CPU.

Packaging copies the files from `JARVIS_VOICE3B_DIR` into
`desktop/voice-build/voice3b/`, checking every SHA-256 pinned in
`desktop/scripts/bundle-voice.mjs`.

| File | Size |
|---|---|
| tokenizer.onnx | 497 MB |
| flow.onnx | 482 MB |
| hift.onnx | 83 MB |

## Redistribution

`licenses/` holds the full texts that ship in `resources\voice\licenses` (pinned by
SHA-256 in `bundle-voice.mjs`): ONNX Runtime 1.21.0 (MIT) and its third-party
notices, DirectML 1.15.4 (Microsoft Software License Terms; the shipped
`DirectML.dll` is byte-identical to the one in the Microsoft.AI.DirectML 1.15.4
NuGet package) and its third-party notices, and Chatterbox (MIT).

Two points to settle before any distributed build:

- **eSpeak NG (GPL-3.0-or-later)**, compiled into `phonemizer`: its corresponding
  source must be obtained and offered (this was already open before Voice 3B).
- **DirectML's terms** permit distribution inside an application for Windows,
  and say the software "may collect information ... and send that to
  Microsoft". The voice process itself cannot open connections; whether
  DirectML reports through Windows' own telemetry service is outside it.
