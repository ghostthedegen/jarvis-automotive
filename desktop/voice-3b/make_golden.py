"""
Voice 3B: writes voice3b.json (what the engine needs to know) and the golden test the engine runs on every
GPU before trusting it: fixed tokens and noise in, the CPU result out.

  python -I make_golden.py --onnx=<dir with tokenizer/flow/hift.onnx> --clip=<24 kHz wav of our D voice> [--fixed-tokens=160]

With --fixed-tokens the golden tokens are padded with silence to that length: the engine pads every piece to it on
the GPU (DirectML is fast only for the first length a session sees, which is the golden test's).
"""
import argparse, hashlib, json, os
import numpy as np
import onnxruntime as ort
import soundfile as sf

ap = argparse.ArgumentParser()
ap.add_argument('--onnx', required=True)
ap.add_argument('--clip', required=True)
ap.add_argument('--fixed-tokens', type=int, default=0)
a = ap.parse_args()
P, SIL = 250, 4299
o = ort.SessionOptions(); o.intra_op_num_threads = 6
S = {n: ort.InferenceSession(os.path.join(a.onnx, f'{n}.onnx'), o, providers=['CPUExecutionProvider']) for n in ('tokenizer', 'flow', 'hift')}
w = sf.read(a.clip, dtype='float32')[0][None]
tok = S['tokenizer'].run(None, {'wav24': w})[0]
tok = np.concatenate([tok, [[SIL] * 3]], axis=1).astype(np.int64)
if a.fixed_tokens:
    assert tok.shape[1] <= a.fixed_tokens
    tok = np.concatenate([tok, np.full((1, a.fixed_tokens - tok.shape[1]), SIL, np.int64)], axis=1)
rng = np.random.default_rng(20261113)
noise = rng.standard_normal((1, 80, 2 * (P + tok.shape[1]))).astype(np.float32)
mel = S['flow'].run(None, {'tokens': tok, 'noise': noise})[0]
L = mel.shape[2] * 480
phase = rng.uniform(-np.pi, np.pi, (1, 8, 1)).astype(np.float32)
sine = rng.standard_normal((1, 9, L)).astype(np.float32)
wav = S['hift'].run(None, {'mel': mel, 'phase': phase, 'sine_noise': sine})[0]
d = a.onnx
for name, arr in (('golden-tokens.bin', tok.astype(np.int64)), ('golden-noise.bin', noise), ('golden-mel.bin', mel), ('golden-phase.bin', phase), ('golden-sine.bin', sine), ('golden-wav.bin', wav)):
    arr.tofile(os.path.join(d, name))
sha = {f: hashlib.sha256(open(os.path.join(d, f), 'rb').read()).hexdigest() for f in sorted(os.listdir(d)) if f.endswith('.onnx') or f.startswith('golden-')}
manifest = {
    'about': 'Voice 3B: British pronunciation and delivery from Kokoro bm_george (D speeds), re-voiced by Chatterbox Nano S3Gen (meanflow) with Voice 3 conditioning. See desktop/voice-3b/README.md.',
    'sampleRate': 24000, 'promptTokens': P, 'silenceToken': SIL, 'silenceTokens': 3, 'melPerToken': 2, 'samplesPerMel': 480, 'harmonics': 8,
    'gainDb': 5.6, 'peak': 0.89, 'fixedTokens': a.fixed_tokens,
    'gainNote': 'Lab 3B was levelled per line (+4.3 dB to the -20 dB speech level); JARVIS applies one fixed gain per piece. 5.6 dB matches the approved lab files as measured by engine_identity.py (2026-11-13).', 'trim': {'thresholdDb': -45, 'leadMs': 25, 'tailMs': 60, 'fadeMs': 5},
    'golden': {'tokens': int(tok.shape[1]), 'mel': int(mel.shape[2]), 'samples': int(wav.shape[1]), 'melTolerance': 0.01, 'wavMinSnrDb': 60},
    'sha256': sha,
}
json.dump(manifest, open(os.path.join(d, 'voice3b.json'), 'w'), indent=2)
print(json.dumps({k: v for k, v in manifest.items() if k != 'sha256'}, indent=1)); print(sha)
