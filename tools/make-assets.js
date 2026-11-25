// Dev-only generator (served locally, run in headless Chrome). Draws an abstract, fictional battery animation,
// records it with MediaRecorder, and POSTs the video, a poster and two hero images to the local /upload sink.
// Nothing here is loaded by index.html and nothing leaves localhost.
const W = 640;
const H = 360;
const DURATION = 6000;
const cv = document.getElementById('c');
const g = cv.getContext('2d');
const log = (m) => { document.getElementById('log').textContent += `${m}\n`; };
const upload = (name, body) => fetch(`/upload?name=${encodeURIComponent(name)}`, { method: 'POST', body });

function cell(ctx, x, y, w, h, fill, glow, flat) {
  ctx.fillStyle = '#06101c'; ctx.strokeStyle = 'rgba(99,214,255,.7)'; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.roundRect(x, y, w, h, 8); ctx.fill(); ctx.stroke();
  const fh = Math.max(0, (h - 8) * fill);
  const grad = ctx.createLinearGradient(0, y + h, 0, y);
  grad.addColorStop(0, '#1d7fb0'); grad.addColorStop(1, '#63d6ff');
  ctx.fillStyle = flat ? '#3aa6d4' : grad; ctx.beginPath(); ctx.roundRect(x + 4, y + h - 4 - fh, w - 8, fh, 5); ctx.fill();
  if (glow) { ctx.fillStyle = `rgba(190,240,255,${glow})`; ctx.fillRect(x + 4, y + h - 4 - fh - 2, w - 8, 3); }
}

function scene(ctx, w, h, t, flat = false) {
  const k = w / W;
  ctx.setTransform(k, 0, 0, k, 0, 0);
  if (flat) { for (let i = 0; i < 12; i++) { ctx.fillStyle = `rgb(${7 - i / 3 | 0},${26 - i * 1.4 | 0},${44 - i * 2.2 | 0})`; ctx.fillRect(0, (i * h) / (12 * k), W, h / (12 * k) + 1); } } else {
    const bg = ctx.createLinearGradient(0, 0, W, H * (h / (H * k)));
    bg.addColorStop(0, '#071a2c'); bg.addColorStop(1, '#020a14');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, W, h / k);
  }
  ctx.strokeStyle = 'rgba(99,214,255,.07)'; ctx.lineWidth = 1;
  for (let x = 0; x < W; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, h / k); ctx.stroke(); }
  // Video: a house silhouette fed by a moving charge line and a wall battery.
  const p = t / DURATION;
  ctx.fillStyle = '#102a3d'; ctx.beginPath(); ctx.moveTo(70, 185); ctx.lineTo(220, 65); ctx.lineTo(370, 185); ctx.lineTo(350, 185); ctx.lineTo(350, 290); ctx.lineTo(90, 290); ctx.lineTo(90, 185); ctx.closePath(); ctx.fill();
  ctx.strokeStyle = '#63d6ff'; ctx.lineWidth = 3; ctx.stroke();
  cell(ctx, 155, 150, 110, 130, .25 + .65 * p, .3, flat);
  ctx.strokeStyle = '#63d6ff'; ctx.beginPath(); ctx.moveTo(265, 215); ctx.lineTo(470, 215); ctx.stroke();
  ctx.fillStyle = '#9beaff'; ctx.beginPath(); ctx.arc(270 + 190 * p, 215, 7, 0, Math.PI * 2); ctx.fill();
  ctx.fillStyle = '#2a86b3'; ctx.fillRect(470, 155, 85, 120);

  if (flat) return;
  const sweep = ((t / 1500) % 1) * (W + 160) - 80;
  const sg = ctx.createLinearGradient(sweep - 60, 0, sweep + 60, 0);
  sg.addColorStop(0, 'rgba(99,214,255,0)'); sg.addColorStop(0.5, 'rgba(99,214,255,.16)'); sg.addColorStop(1, 'rgba(99,214,255,0)');
  ctx.fillStyle = sg; ctx.fillRect(0, 0, W, H);
}

function still(name, w, h, t, kind) {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const ctx = c.getContext('2d');
  if (kind === 'poster') scene(ctx, w, h, t, true);
  else {
    ctx.fillStyle = kind === 'report' ? '#102b40' : '#e4edf2'; ctx.fillRect(0, 0, w, h);
    if (kind === 'report') {
      // Product portrait: a freestanding stacked unit and its pool of light.
      ctx.fillStyle = '#1c4355'; ctx.beginPath(); ctx.ellipse(w * .5, h * .84, w * .3, h * .09, 0, 0, Math.PI * 2); ctx.fill();
      for (let i = 0; i < 3; i++) { ctx.fillStyle = i === 1 ? '#b5d9e2' : '#d5edf0'; ctx.fillRect(w * .37, h * (.18 + i * .19), w * .26, h * .17); ctx.fillStyle = '#3a9dba'; ctx.fillRect(w * .4, h * (.3 + i * .19), w * .04, h * .012); }
    } else {
      // Editorial illustration: rooftops with solar panels beneath a rising trend line.
      ctx.fillStyle = '#b9ccd4'; ctx.fillRect(0, h * .72, w, h * .28);
      for (let i = 0; i < 4; i++) { const x = w * (.06 + i * .24); ctx.fillStyle = '#466779'; ctx.beginPath(); ctx.moveTo(x, h * .65); ctx.lineTo(x + w * .1, h * .38); ctx.lineTo(x + w * .2, h * .65); ctx.closePath(); ctx.fill(); ctx.fillStyle = '#274e65'; ctx.fillRect(x + w * .04, h * .64, w * .13, h * .19); }
      ctx.strokeStyle = '#1695b4'; ctx.lineWidth = 6; ctx.beginPath(); ctx.moveTo(w * .08, h * .37); ctx.lineTo(w * .35, h * .28); ctx.lineTo(w * .62, h * .19); ctx.lineTo(w * .92, h * .08); ctx.stroke();
    }
  }
  return new Promise((res) => c.toBlob((b) => upload(name, b).then(res), 'image/png'));
}

// Minimal WebM (EBML) muxer: VP8 frames from WebCodecs, real durations and a cue per key frame, so seeking works.
const enc = new TextEncoder();
const num = (n, len) => { const o = new Uint8Array(len); for (let i = len - 1; i >= 0; i--) { o[i] = n % 256; n = Math.floor(n / 256); } return o; };
const idBytes = (id) => { const l = id > 0xffffff ? 4 : id > 0xffff ? 3 : id > 0xff ? 2 : 1; return num(id, l); };
const cat = (parts) => { const o = new Uint8Array(parts.reduce((a, p) => a + p.length, 0)); let at = 0; for (const p of parts) { o.set(p, at); at += p.length; } return o; };
const el = (id, data) => cat([idBytes(id), new Uint8Array([0x01, 0, 0, 0, ...num(data.length, 4)]), data]);
const uint = (id, n) => el(id, num(n, 4));
const str = (id, s) => el(id, enc.encode(s));
const f64 = (id, v) => { const b = new Uint8Array(8); new DataView(b.buffer).setFloat64(0, v); return el(id, b); };

function mux(frames, width, height, durationMs) {
  const header = el(0x1a45dfa3, cat([uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), str(0x4282, 'webm'), uint(0x4287, 4), uint(0x4285, 2)]));
  const info = el(0x1549a966, cat([uint(0x2ad7b1, 1000000), str(0x4d80, 'jarvis-prototype'), str(0x5741, 'jarvis-prototype'), f64(0x4489, durationMs)]));
  const track = el(0x1654ae6b, el(0xae, cat([uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 1), str(0x86, 'V_VP8'), el(0xe0, cat([uint(0xb0, width), uint(0xba, height)]))])));
  const clusters = [];
  const cueInfo = [];
  let at = 0;
  for (let s = 0; s < frames.length; s += 30) {
    const group = frames.slice(s, s + 30);
    const blocks = group.map((f) => el(0xa3, cat([new Uint8Array([0x81, ...num(Math.round(f.t - group[0].t), 2), f.key ? 0x80 : 0]), f.data])));
    const cluster = el(0x1f43b675, cat([uint(0xe7, Math.round(group[0].t)), ...blocks]));
    cueInfo.push({ t: Math.round(group[0].t), at });
    clusters.push(cluster); at += cluster.length;
  }
  const cues = (base) => el(0x1c53bb6b, cat(cueInfo.map((c) => el(0xbb, cat([uint(0xb3, c.t), el(0xb7, cat([uint(0xf7, 1), uint(0xf1, c.at + base)]))])))));
  const probe = cues(0).length;
  const base = info.length + track.length + probe;
  return cat([header, el(0x18538067, cat([info, track, cues(base), ...clusters]))]);
}

async function record() {
  const frames = [];
  const enc2 = new VideoEncoder({ output: (chunk) => { const data = new Uint8Array(chunk.byteLength); chunk.copyTo(data); frames.push({ t: chunk.timestamp / 1000, key: chunk.type === 'key', data }); }, error: (e) => upload('ma-error.txt', String(e)) });
  await upload('ma-p1.txt', `VideoEncoder=${typeof VideoEncoder}`);
  enc2.configure({ codec: 'vp8', width: W, height: H, bitrate: 450000, framerate: 30 });
  const count = (DURATION / 1000) * 30;
  for (let i = 0; i < count; i++) {
    scene(g, W, H, (i * 1000) / 30);
    const vf = new VideoFrame(cv, { timestamp: Math.round((i * 1e6) / 30) });
    enc2.encode(vf, { keyFrame: i % 30 === 0 });
    vf.close();
    if (enc2.encodeQueueSize > 8) await new Promise((r) => { setTimeout(r, 5); });
  }
  await upload('ma-p2.txt', `queued frames=${frames.length}`);
  await enc2.flush();
  const webm = mux(frames, W, H, DURATION);
  await upload('helio-demo.webm', webm);
  await upload('ma-info.txt', `frames=${frames.length} bytes=${webm.length}`);
}

(async () => {
  try {
    await upload('ma-start.txt', 'start');
    await still('helio-demo-poster.png', 640, 360, 2000, 'poster');
    await still('hero-report.png', 640, 373, 3600, 'report');
    await still('hero-preview.png', 640, 299, 4800, 'preview');
    await record();
    await upload('make-assets.done', 'ok');
    log('done');
  } catch (e) { await upload('make-assets.error', String(e && e.stack ? e.stack : e)); }
})();
