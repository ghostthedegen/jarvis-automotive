"""
Voice 3B production export: Chatterbox Nano's S3 speech tokenizer, S3Gen meanflow flow decoder and HiFT vocoder
as full-precision ONNX graphs for onnxruntime-node, with Voice 3's reference conditioning baked into the flow graph.

  python -I export_3b.py --model=<nano dir> --ref=<ref-F.wav> --out=<new dir> --clips=<wav>,<wav>,... [--only=tokenizer|flow|hift]

On an 8 GB PC run it once per part (--only=tokenizer, then flow, then hift).

Graphs (all fp32, opset 17, batch 1):
  tokenizer.onnx  wav24 [1, N] float  -> tokens [1, T] int64       (24 kHz in; resampled to 16 kHz in-graph)
  flow.onnx       tokens [1, T] int64, noise [1, 80, 2*(P+T)] float -> mel [1, 80, 2T]
  hift.onnx       mel [1, 80, M], phase [1, 8, 1], sine_noise [1, 9, 480M] -> wav [1, 480M]   (HiFT's noise-branch output is unused at inference)
The STFTs (tokenizer mel, HiFT source) and the inverse STFT (HiFT output) are written as convolutions: same maths,
no complex tensors. Random inputs are explicit so the runtime and this script can be compared exactly.
"""
import argparse
import json
import math
import os
import time

import numpy as np
import torch
import torch.nn as nn
import torch.nn.functional as F

ap = argparse.ArgumentParser()
ap.add_argument('--model', required=True)
ap.add_argument('--ref', required=True)
ap.add_argument('--out', required=True)
ap.add_argument('--only', default='tokenizer,flow,hift')
ap.add_argument('--clips', required=True, help='comma-separated 24 kHz wavs of our own Kokoro D voice, used only to verify the exports')
args = ap.parse_args()
os.makedirs(args.out, exist_ok=True)
torch.set_num_threads(6)

from chatterbox.tts_turbo import ChatterboxTurboTTS  # noqa: E402
from chatterbox.models.s3gen.utils.mask import make_pad_mask  # noqa: E402
import s3tokenizer.model_v2 as mv2  # noqa: E402


def _rotary_real(xq, xk, freqs_cis):
    freqs = freqs_cis
    """apply_rotary_emb with the rotation table as real [T, D, 2] instead of complex (same arithmetic)."""
    if torch.is_complex(freqs):
        freqs = torch.view_as_real(freqs)
    cos = freqs[:, :, 0].unsqueeze(0).unsqueeze(2).to(xq.dtype)
    sin = freqs[:, :, 1].unsqueeze(0).unsqueeze(2).to(xq.dtype)
    D = xq.shape[-1]
    xq_r = torch.cat((-xq[:, :, :, D // 2:], xq[:, :, :, :D // 2]), dim=-1)
    D = xk.shape[-1]
    xk_r = torch.cat((-xk[:, :, :, D // 2:], xk[:, :, :, :D // 2]), dim=-1)
    return xq * cos + xq_r * sin, xk * cos + xk_r * sin


mv2.apply_rotary_emb = _rotary_real


def _pad_mask_traceable(lengths, max_len=0):
    """make_pad_mask without .item(), so the sequence length stays dynamic in the exported graph (same values)."""
    lengths = lengths.long()
    n = lengths.max() if not max_len else torch.tensor(max_len)
    seq = torch.arange(0, n, dtype=torch.int64)
    return seq.unsqueeze(0) >= lengths.unsqueeze(-1)


import chatterbox.models.s3gen.flow as _flow_mod  # noqa: E402
import chatterbox.models.s3gen.transformer.upsample_encoder as _ue_mod  # noqa: E402
_flow_mod.make_pad_mask = _pad_mask_traceable
_ue_mod.make_pad_mask = _pad_mask_traceable
make_pad_mask = _pad_mask_traceable

# Only the S3Gen half of Nano is needed (no T3 language model, no voice encoder): loads ~1 GB instead of ~2 GB.
from safetensors.torch import load_file  # noqa: E402
from chatterbox.models.s3gen import S3Gen  # noqa: E402
from chatterbox.models.s3gen.const import S3GEN_SR  # noqa: E402
s3 = S3Gen(meanflow=True)
s3.load_state_dict(load_file(os.path.join(args.model, 's3gen_meanflow.safetensors')), strict=True)
s3 = s3.eval()
tok = s3.tokenizer.eval()
flow = s3.flow.eval()
hift = s3.mel2wav.eval()
# Voice 3's decoder conditioning, exactly as ChatterboxTurboTTS.prepare_conditionals builds it (norm_loudness=True).
import librosa  # noqa: E402
_w, _ = librosa.load(args.ref, sr=S3GEN_SR)
_w = ChatterboxTurboTTS.norm_loudness(None, _w, S3GEN_SR)
_w = _w[:ChatterboxTurboTTS.DEC_COND_LEN]
with torch.no_grad():
    ref = s3.embed_ref(_w, S3GEN_SR, device='cpu')
ref = {k: (v.detach().clone() if torch.is_tensor(v) else v) for k, v in ref.items()}
P = int(ref['prompt_token'].shape[1])
print('prompt tokens', P, 'prompt feat', tuple(ref['prompt_feat'].shape), 'embedding', tuple(ref['embedding'].shape))


# ---------------------------------------------------------------- tokenizer
def kaiser_lowpass(up, down, taps_per_phase=32, beta=8.6):
    """FIR for 24 kHz -> 16 kHz (x2 up, /3 down): cutoff at 0.95 of the new Nyquist."""
    n = taps_per_phase * up * 3 + 1
    fc = 0.95 * 0.5 / max(up, down)
    t = np.arange(n) - (n - 1) / 2
    h = 2 * fc * np.sinc(2 * fc * t) * np.kaiser(n, beta)
    return (h / h.sum() * up).astype(np.float32)


class Tokenizer(nn.Module):
    def __init__(self):
        super().__init__()
        self.q = tok
        self.register_buffer('fir', torch.from_numpy(kaiser_lowpass(2, 3))[None, None])
        n_fft, self.hop = 400, 160
        w = torch.hann_window(n_fft)
        k = torch.arange(n_fft // 2 + 1)[:, None].float()
        n = torch.arange(n_fft)[None].float()
        ang = 2 * math.pi * k * n / n_fft
        self.register_buffer('kr', (torch.cos(ang) * w)[:, None])
        self.register_buffer('ki', (-torch.sin(ang) * w)[:, None])
        self.register_buffer('mel', tok._mel_filters.clone())
        self.register_buffer('freqs', torch.view_as_real(tok.encoder.freqs_cis).float().clone())

    def encode(self, mels):
        """AudioEncoderV2.forward for one unpadded clip (all masks are ones), then the FSQ codebook."""
        e = tok.encoder
        x = F.gelu(e.conv1(mels))
        x = F.gelu(e.conv2(x))
        x = x.permute(0, 2, 1)
        bias = torch.zeros_like(x[:, :, 0])[:, None, None, :]
        pad = torch.ones_like(x[:, :, :1]) > 0
        fr = self.freqs[:x.shape[1]]
        for block in e.blocks:
            x = block(x, bias, pad, fr)
        return tok.quantizer.encode(x)

    def mels(self, wav24):
        # 24 kHz -> 16 kHz: zero-stuff x2, low-pass, take every third sample.
        x = wav24[:, None, :]
        up = torch.zeros(1, 1, x.shape[2] * 2, dtype=x.dtype)
        up = up.index_copy(2, torch.arange(0, x.shape[2] * 2, 2), x)
        L = self.fir.shape[2]
        y = F.conv1d(F.pad(up, (L // 2, L // 2)), self.fir, stride=3)
        # pad to a multiple of 40 ms, as S3Tokenizer.pad does
        n = y.shape[2]
        tgt = ((n + 639) // 640) * 640
        y = F.pad(y, (0, tgt - n))
        # log-mel exactly as S3Tokenizer.log_mel_spectrogram (centre, reflect, drop last frame)
        z = F.pad(y, (200, 200), mode='reflect')
        re_ = F.conv1d(z, self.kr, stride=self.hop)
        im_ = F.conv1d(z, self.ki, stride=self.hop)
        mag = (re_ ** 2 + im_ ** 2)[..., :-1]
        mel = torch.matmul(self.mel, mag[0])
        log = torch.clamp(mel, min=1e-10).log10()
        log = torch.maximum(log, log.max() - 8.0)
        log = (log + 4.0) / 4.0
        return log[None]

    def forward(self, wav24):
        return self.encode(self.mels(wav24)).long()


def ref_tokens(wav24_np):
    """The lab pipeline: librosa (soxr_hq) to 16 kHz, then the tokenizer as nano_revoice.py calls it."""
    import librosa
    x16 = librosa.resample(wav24_np, orig_sr=24000, target_sr=16000)
    t, _ = tok.forward([x16])
    return t[0].long()


# ---------------------------------------------------------------- flow
class Flow(nn.Module):
    def __init__(self):
        super().__init__()
        self.f = flow
        self.register_buffer('prompt_token', ref['prompt_token'].long())
        self.register_buffer('prompt_feat', ref['prompt_feat'].float())
        self.register_buffer('embedding', ref['embedding'].float())

    def forward(self, tokens, noise):
        f = self.f
        emb = F.normalize(torch.atleast_2d(self.embedding), dim=1)
        emb = f.spk_embed_affine_layer(emb)
        token = torch.cat([self.prompt_token, tokens], dim=1)
        token_len = torch.tensor([1], dtype=torch.int64) * token.shape[1]
        mask = (~make_pad_mask(token_len)).unsqueeze(-1).to(emb)
        token = f.input_embedding(token.long()) * mask
        h, h_masks = f.encoder(token, token_len)
        h_lengths = h_masks.sum(dim=-1).squeeze(dim=-1)
        mel_len1 = self.prompt_feat.shape[1]
        h = f.encoder_proj(h)
        conds = torch.zeros([1, h.shape[1], f.output_size], dtype=h.dtype)
        conds = torch.cat([self.prompt_feat, conds[:, mel_len1:]], dim=1).transpose(1, 2)
        mask = (~make_pad_mask(h_lengths)).unsqueeze(1).to(h)
        mu = h.transpose(1, 2).contiguous()
        x = noise
        est = f.decoder.estimator
        t_span = torch.linspace(0, 1, 3)
        for i in range(2):  # meanflow, two Euler steps (n_cfm_timesteps=2), as S3Gen.inference
            t, r = t_span[i:i + 1], t_span[i + 1:i + 2]
            dxdt = est.forward(x, mask=mask, mu=mu, t=t, spks=emb, cond=conds, r=r)
            x = x + (r - t) * dxdt
        return x[:, :, mel_len1:]


def ref_flow(tokens, noise):
    """S3Gen.flow_inference with the same noise: z is the full noise (prompt part included)."""
    import chatterbox.models.s3gen.flow_matching as fm
    orig, orig_r = torch.randn_like, torch.randn
    try:
        # z (prompt + generated) and noised_mels (generated part) both come from the given noise
        torch.randn_like = lambda mu, *a, **k: noise.clone()
        torch.randn = lambda *a, **k: noise[:, :, 2 * P:].clone()
        out = s3.flow_inference(tokens, ref_dict={k: v for k, v in ref.items()}, n_cfm_timesteps=2, finalize=True)
    finally:
        torch.randn_like, torch.randn = orig, orig_r
    return out


# ---------------------------------------------------------------- hift
class HiFT(nn.Module):
    def __init__(self):
        super().__init__()
        self.h = hift
        n_fft, self.hop = 16, 4
        w = torch.from_numpy(hift.stft_window.numpy().astype(np.float32))
        k = torch.arange(n_fft // 2 + 1)[:, None].float()
        n = torch.arange(n_fft)[None].float()
        ang = 2 * math.pi * k * n / n_fft
        self.register_buffer('kr', (torch.cos(ang) * w)[:, None])
        self.register_buffer('ki', (-torch.sin(ang) * w)[:, None])
        c = torch.full((n_fft // 2 + 1, 1), 2.0)
        c[0] = c[-1] = 1.0
        # inverse real DFT of a one-sided spectrum, windowed, as transposed-conv kernels [F, 1, n_fft]
        self.register_buffer('ir', (c * torch.cos(ang) / n_fft * w)[:, None])
        self.register_buffer('ii', (-c * torch.sin(ang) / n_fft * w)[:, None])
        self.register_buffer('w2', (w ** 2)[None, None])
        self.register_buffer('trim_fade', s3.trim_fade.clone())

    def stft(self, x):  # x [1, L] -> real, imag [1, 9, frames]; centre=True, reflect
        z = F.pad(x[:, None], (8, 8), mode='reflect')
        return F.conv1d(z, self.kr, stride=self.hop), F.conv1d(z, self.ki, stride=self.hop)

    def istft(self, mag, phase):
        mag = torch.clip(mag, max=1e2)
        re_, im_ = mag * torch.cos(phase), mag * torch.sin(phase)
        y = F.conv_transpose1d(re_, self.ir, stride=self.hop) + F.conv_transpose1d(im_, self.ii, stride=self.hop)
        env = F.conv_transpose1d(torch.ones_like(re_[:, :1]), self.w2, stride=self.hop)
        y = y[:, 0, 8:-8]
        env = env[:, 0, 8:-8]
        return y / torch.where(env > 1e-11, env, torch.ones_like(env))

    def forward(self, mel, phase, sine_noise):
        h = self.h
        f0 = h.f0_predictor(mel)
        s = h.f0_upsamp(f0[:, None]).transpose(1, 2)  # [1, L, 1]
        # SourceModuleHnNSF / SineGen with explicit randomness
        sg = h.m_source.l_sin_gen
        f0s = s.transpose(1, 2)  # [1, 1, L]
        harm = torch.arange(1, sg.harmonic_num + 2, dtype=f0s.dtype)[None, :, None]
        F_mat = f0s * harm / sg.sampling_rate
        theta = 2 * np.pi * (torch.cumsum(F_mat, dim=-1) % 1)
        ph = torch.cat([torch.zeros(1, 1, 1), phase], dim=1)
        sine = sg.sine_amp * torch.sin(theta + ph)
        uv = (f0s > sg.voiced_threshold).to(f0s.dtype)
        amp = uv * sg.noise_std + (1 - uv) * sg.sine_amp / 3
        sine = sine * uv + amp * sine_noise
        sine_merge = h.m_source.l_tanh(h.m_source.l_linear(sine.transpose(1, 2)))  # [1, L, 1]
        src = sine_merge.transpose(1, 2)  # [1, 1, L]
        # decode, as HiFTGenerator.decode
        sr, si_ = self.stft(src[:, 0])
        s_stft = torch.cat([sr, si_], dim=1)
        x = h.conv_pre(mel)
        for i in range(h.num_upsamples):
            x = F.leaky_relu(x, h.lrelu_slope)
            x = h.ups[i](x)
            if i == h.num_upsamples - 1:
                x = h.reflection_pad(x)
            si = h.source_downs[i](s_stft)
            si = h.source_resblocks[i](si)
            x = x + si
            xs = None
            for j in range(h.num_kernels):
                r = h.resblocks[i * h.num_kernels + j](x)
                xs = r if xs is None else xs + r
            x = xs / h.num_kernels
        x = F.leaky_relu(x)
        x = h.conv_post(x)
        nf = 9
        mag = torch.exp(x[:, :nf, :])
        phs = torch.sin(x[:, nf:, :])
        y = self.istft(mag, phs)
        y = torch.clamp(y, -h.audio_limit, h.audio_limit)
        n = self.trim_fade.shape[0]
        head = y[:, :n] * self.trim_fade
        return torch.cat([head, y[:, n:]], dim=1)


def ref_hift(mel, phase, sine_noise, source_noise):
    """HiFTGenerator.inference + trim_fade with the same random draws injected."""
    import chatterbox.models.s3gen.hifigan as hg
    calls = {'n': 0}
    orig_rl, orig_sample = torch.randn_like, hg.Uniform.sample

    def rl(x, *a, **k):
        calls['n'] += 1
        return sine_noise.clone() if calls['n'] == 1 else source_noise.clone()

    def sample(self, sample_shape=torch.Size()):
        return torch.cat([torch.zeros(1, 1, 1), phase], dim=1)
    try:
        hg.torch.randn_like = rl
        hg.Uniform.sample = sample
        y, _ = s3.hift_inference(mel, None)
    finally:
        hg.torch.randn_like = orig_rl
        hg.Uniform.sample = orig_sample
    y = y.clone()
    y[:, :len(s3.trim_fade)] *= s3.trim_fade
    return y


# ---------------------------------------------------------------- export + verify
import onnxruntime as ort  # noqa: E402
import soundfile as sf  # noqa: E402
import librosa  # noqa: E402

report = {'promptTokens': P}
samples = args.clips.split(',')
wavs = [sf.read(p, dtype='float32')[0] for p in samples]


def sess(name):
    o = ort.SessionOptions()
    o.intra_op_num_threads = 6
    return ort.InferenceSession(os.path.join(args.out, name), o, providers=['CPUExecutionProvider'])


only = args.only.split(',')
if 'tokenizer' in only:
    m = Tokenizer().eval()
    x = torch.from_numpy(wavs[1])[None]
    with torch.no_grad():
        torch.onnx.export(m, (x,), os.path.join(args.out, 'tokenizer.onnx'), input_names=['wav24'], output_names=['tokens'],
                          dynamic_axes={'wav24': {1: 'n'}, 'tokens': {1: 't'}}, opset_version=17, do_constant_folding=True)
    s = sess('tokenizer.onnx')
    res = []
    for w in wavs:
        with torch.no_grad():
            tt = m(torch.from_numpy(w)[None])[0].numpy()
        to = s.run(None, {'wav24': w[None]})[0][0]
        tr = ref_tokens(w).numpy()
        with torch.no_grad():
            mm = m.mels(torch.from_numpy(w)[None])
            orig, _ = tok.quantize(mm, torch.tensor([mm.shape[2]]))
        orig = orig[0].numpy()
        n = min(len(to), len(tr))
        res.append({'rewriteVsOriginalEncoder': float(np.mean(orig == tt)) if len(orig) == len(tt) else 'len mismatch','len': [int(len(to)), int(len(tr))], 'onnxVsTorchWrapper': float(np.mean(to == tt)), 'onnxVsLabSoxr': float(np.mean(to[:n] == tr[:n]))})
    report['tokenizer'] = res
    print('tokenizer', res)

if 'flow' in only:
    m = Flow().eval()
    cases = []
    for w in wavs:
        t_ = torch.cat([ref_tokens(w), torch.tensor([4299, 4299, 4299])])[None]
        nz = torch.randn(1, 80, 2 * (P + t_.shape[1]))
        with torch.no_grad():
            cases.append((t_.numpy(), nz.numpy(), ref_flow(t_, nz).numpy(), m(t_, nz).numpy()))
    T = 40
    with torch.no_grad():
        torch.onnx.export(m, (torch.randint(0, 6561, (1, T)), torch.randn(1, 80, 2 * (P + T))), os.path.join(args.out, 'flow.onnx'),
                          input_names=['tokens', 'noise'], output_names=['mel'],
                          dynamic_axes={'tokens': {1: 't'}, 'noise': {2: 'm'}, 'mel': {2: 'mo'}}, opset_version=17, do_constant_folding=True)
    # Free what only the flow export needed; the HiFT export below still uses s3, hift and tok.
    del m
    import gc
    gc.collect()
    s = sess('flow.onnx')
    res = []
    for tk_, nz_, mr, mw in cases:
        a = time.perf_counter()
        mo = s.run(None, {'tokens': tk_, 'noise': nz_})[0]
        ms = (time.perf_counter() - a) * 1000
        res.append({'T': int(tk_.shape[1]), 'shape': list(mo.shape), 'maxAbsDiffVsS3Gen': float(np.max(np.abs(mo - mr))),
                    'wrapperVsS3Gen': float(np.max(np.abs(mw - mr))), 'meanAbs': float(np.mean(np.abs(mr))), 'onnxMs': round(ms)})
    report['flow'] = res
    print('flow', res)

if 'hift' in only:
    m = HiFT().eval()
    cases = []
    for w in wavs:
        t_ = torch.cat([ref_tokens(w), torch.tensor([4299, 4299, 4299])])[None]
        with torch.no_grad():
            mr = ref_flow(t_, torch.randn(1, 80, 2 * (P + t_.shape[1])))
        L = mr.shape[2] * 480
        ph, n1, n2 = torch.rand(1, 8, 1) * 2 * math.pi - math.pi, torch.randn(1, 9, L), torch.randn(1, L, 1)
        with torch.no_grad():
            yr = ref_hift(mr, ph, n1, n2).numpy()
            yw = m(mr, ph, n1).numpy()
        cases.append(({'mel': mr.numpy(), 'phase': ph.numpy(), 'sine_noise': n1.numpy()}, yr, yw))
    M = 60
    L = M * 480
    ex = (torch.randn(1, 80, M) * 2 - 5, torch.rand(1, 8, 1) * 2 * math.pi - math.pi, torch.randn(1, 9, L))
    with torch.no_grad():
        torch.onnx.export(m, ex, os.path.join(args.out, 'hift.onnx'), input_names=['mel', 'phase', 'sine_noise'], output_names=['wav'],
                          dynamic_axes={'mel': {2: 'm'}, 'sine_noise': {2: 'l'}, 'wav': {1: 'lo'}}, opset_version=17, do_constant_folding=True)
    del m, s3
    import gc
    gc.collect()
    s = sess('hift.onnx')
    res = []
    for feeds, yr, yw in cases:
        a = time.perf_counter()
        yo = s.run(None, feeds)[0]
        ms = (time.perf_counter() - a) * 1000
        n = min(yo.shape[1], yr.shape[1])
        snr = lambda o: float(10 * np.log10(np.sum(yr[:, :n] ** 2) / (np.sum((o[:, :n] - yr[:, :n]) ** 2) + 1e-20)))
        res.append({'samples': [int(yo.shape[1]), int(yr.shape[1])], 'maxAbsDiff': float(np.max(np.abs(yo[:, :n] - yr[:, :n]))), 'peak': float(np.max(np.abs(yr))),
                    'snrDbOnnx': round(snr(yo), 1), 'snrDbWrapper': round(snr(yw), 1), 'onnxMs': round(ms), 'audioSec': round(n / 24000, 2)})
    report['hift'] = res
    print('hift', res)

prev = os.path.join(args.out, 'export-report.json')
old = json.load(open(prev)) if os.path.exists(prev) else {}
old.update(report)
json.dump(old, open(prev, 'w'), indent=2)
