import { useEffect, useMemo } from 'react'
import { useFrame } from '@react-three/fiber'
import * as THREE from 'three'
import { TIERS } from '../lib/assistant/coreQuality'

/**
 * The Living Particle core: a sphere of fine particles with soft energy
 * inside it and a thin halo orbiting close by.
 *
 * Everything moves on the GPU. The particles are one static buffer written
 * once; the vertex shader places each of them every frame from a handful of
 * uniforms (time, the live level, and the state's motion). Nothing is
 * re-uploaded, nothing is allocated per frame, and React never re-renders it:
 * the scene writes `CoreDrive` and the shader reads it.
 *
 * There is no full-screen post-processing. The glow is the particles' own
 * additive falloff plus one small sprite behind the sphere, sized to it.
 */

/** Everything the core animates from. Written by the scene every frame. */
export type CoreDrive = {
  time: number
  /** Accumulated rotation, advanced by the scene at the state's swirl rate: changing speed never jumps it. */
  spin: number
  /** 0..1, the existing microphone level while listening, the speaker's while speaking. */
  level: number
  expand: number
  swirl: number
  inflow: number
  order: number
  wave: number
  react: number
  glow: number
  settle: number
  /** A brief pulse for a real event (heard, a task milestone, presented), 0..1. */
  pulse: number
  color: THREE.Color
  hot: THREE.Color
  /** The sphere's radius on screen, in device pixels: sizes each particle. */
  radiusPx: number
  /** How many of the particles to draw (coreQuality tiers). */
  count: number
}

const MAX = TIERS[0]

/** A small seeded generator, so the sphere is the same every launch. */
function rng(seed: number) {
  let s = seed >>> 0
  return () => {
    s = (s + 0x6d2b79f5) >>> 0
    let t = s
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

/**
 * The particles. Kinds are mixed through the buffer rather than grouped, so
 * drawing only the first N (a lower quality tier) keeps the same proportions.
 */
function buildCoreGeometry(n = MAX): THREE.BufferGeometry {
  const r = rng(20261112)
  const dir = new Float32Array(n * 3)
  const rad = new Float32Array(n)
  const seed = new Float32Array(n)
  const kind = new Float32Array(n)
  const size = new Float32Array(n)
  for (let i = 0; i < n; i++) {
    const z = r() * 2 - 1
    const phi = r() * Math.PI * 2
    const s = Math.sqrt(1 - z * z)
    dir[i * 3] = s * Math.cos(phi)
    dir[i * 3 + 1] = z
    dir[i * 3 + 2] = s * Math.sin(phi)
    const k = r()
    // 58% surface, 28% inner energy, 14% halo.
    const kd = k < 0.58 ? 0 : k < 0.86 ? 1 : 2
    kind[i] = kd
    seed[i] = r()
    if (kd === 0) {
      rad[i] = 1 + (r() - 0.5) * 0.05
      size[i] = 0.9 + r() * 0.7
    } else if (kd === 1) {
      rad[i] = Math.pow(r(), 0.55) * 0.9
      size[i] = 0.7 + r() * 0.9
    } else {
      rad[i] = 1.1 + Math.pow(r(), 1.6) * 0.42
      size[i] = 0.5 + r() * 0.7
    }
  }
  const g = new THREE.BufferGeometry()
  // `position` is required by three for bounds; the shader places from aDir.
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(n * 3), 3))
  g.setAttribute('aDir', new THREE.BufferAttribute(dir, 3))
  g.setAttribute('aRad', new THREE.BufferAttribute(rad, 1))
  g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1))
  g.setAttribute('aKind', new THREE.BufferAttribute(kind, 1))
  g.setAttribute('aSize', new THREE.BufferAttribute(size, 1))
  // The sphere never leaves this, so three never culls it by mistake.
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1.8)
  return g
}

const VERTEX = /* glsl */ `
uniform float uTime, uSpin, uLevel, uExpand, uInflow, uOrder, uWave, uReact, uGlow, uSettle, uPulse, uRadiusPx;
attribute vec3 aDir;
attribute float aRad, aSeed, aKind, aSize;
varying float vAlpha;
varying float vHot;

mat3 rotAxis(vec3 ax, float a) {
  float c = cos(a), s = sin(a), t = 1.0 - c;
  return mat3(
    t * ax.x * ax.x + c,        t * ax.x * ax.y + s * ax.z, t * ax.x * ax.z - s * ax.y,
    t * ax.x * ax.y - s * ax.z, t * ax.y * ax.y + c,        t * ax.y * ax.z + s * ax.x,
    t * ax.x * ax.z + s * ax.y, t * ax.y * ax.z - s * ax.x, t * ax.z * ax.z + c
  );
}

void main() {
  float t = uTime;
  bool shell = aKind < 0.5;
  bool inner = aKind > 0.5 && aKind < 1.5;
  vec3 d = aDir;

  // Thinking: the surface organises itself into even latitude bands.
  if (shell && uOrder > 0.001) {
    float lat = asin(clamp(d.y, -1.0, 1.0));
    float band = floor(lat / 0.2244 + 0.5) * 0.2244;
    vec2 xz = normalize(d.xz + vec2(1e-5));
    vec3 banded = vec3(xz.x * cos(band), sin(band), xz.y * cos(band));
    d = normalize(mix(d, banded, uOrder * 0.8));
  }

  float r = aRad;
  // Breathing: slow, shared, with a little individual phase.
  float breath = sin(t * 0.85 + aSeed * 0.8) * 0.5 + 0.5;
  r *= 1.0 + 0.022 * breath + 0.065 * uExpand;

  if (shell) {
    // Listening: a restrained wave travelling through the surface.
    float wave = sin(dot(d, vec3(0.28, 0.93, 0.24)) * 8.0 - t * 3.0);
    r += uWave * 0.03 * wave;
    // The outer particles follow the live level, each a little differently.
    float jitter = 0.55 + 0.45 * sin(aSeed * 61.0 + t * (1.3 + aSeed * 1.7));
    r += uReact * uLevel * 0.16 * jitter;
  } else if (inner) {
    // Energy drawn towards the centre: each particle travels inward and
    // starts again at the edge.
    float ph = fract(aSeed * 7.31 - t * 0.11 * (0.6 + aSeed));
    r = mix(r, ph * 0.92, uInflow);
  } else {
    r *= 1.0 + 0.04 * sin(t * 0.45 + aSeed * 12.0);
  }

  // Rotation: the surface turns slowly, the inside against it, the halo on
  // its own tilted axes.
  float rate = aKind > 1.5 ? (0.45 + aSeed * 0.6) : (inner ? -0.65 : 0.32);
  vec3 axis = aKind > 1.5 ? normalize(vec3(sin(aSeed * 20.0) * 0.45, 1.0, cos(aSeed * 13.0) * 0.45)) : vec3(0.0, 1.0, 0.0);
  vec3 p = rotAxis(axis, uSpin * rate) * d * r;

  // Sleep: everything settles towards the centre.
  p *= mix(1.0, 0.28 + 0.12 * aSeed, uSettle);

  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_Position = projectionMatrix * mv;

  // Nearer particles brighter, which is what makes it read as a sphere.
  float front = clamp(p.z * 0.5 + 0.5, 0.0, 1.0);
  vHot = inner ? clamp(1.0 - r * 1.15, 0.0, 1.0) : 0.0;
  float base = aKind > 1.5 ? 0.45 : (inner ? 0.42 : 1.0);
  vAlpha = base * (0.4 + 0.6 * front) * (0.7 + 0.5 * uGlow + 0.5 * uPulse) * (1.0 - 0.55 * uSettle);
  gl_PointSize = max(1.0, aSize * uRadiusPx * 0.0125 * (1.0 + 0.25 * uPulse));
}
`

const FRAGMENT = /* glsl */ `
uniform vec3 uColor, uHot;
varying float vAlpha;
varying float vHot;
void main() {
  float d = length(gl_PointCoord - 0.5);
  // A bright pin with a short soft edge: reads as a particle, not a blur.
  float a = smoothstep(0.5, 0.0, d);
  a = a * a * 0.7 + smoothstep(0.22, 0.0, d) * 0.6;
  vec3 col = mix(uColor, uHot, vHot);
  gl_FragColor = vec4(col, a * vAlpha);
}
`

const GLOW_VERTEX = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`

const GLOW_FRAGMENT = /* glsl */ `
uniform vec3 uColor, uHot;
uniform float uGlow, uLevel, uPulse, uSettle;
varying vec2 vUv;
void main() {
  float d = length(vUv - 0.5) * 2.0;
  float core = exp(-d * d * 14.0);
  float halo = exp(-d * d * 3.2) * 0.3;
  float k = (core * 0.9 + halo) * (0.35 + 0.65 * uGlow + 0.35 * uLevel + 0.5 * uPulse) * (1.0 - 0.7 * uSettle);
  vec3 col = mix(uColor, uHot, core * 0.6);
  gl_FragColor = vec4(col, k * 0.42);
}
`

export function ParticleCore({ drive }: { drive: CoreDrive }) {
  const geometry = useMemo(() => buildCoreGeometry(), [])
  const material = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: VERTEX,
        fragmentShader: FRAGMENT,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uTime: { value: 0 },
          uLevel: { value: 0 },
          uExpand: { value: 0 },
          uSpin: { value: 0 },
          uInflow: { value: 0 },
          uOrder: { value: 0 },
          uWave: { value: 0 },
          uReact: { value: 0 },
          uGlow: { value: 0.5 },
          uSettle: { value: 0 },
          uPulse: { value: 0 },
          uRadiusPx: { value: 200 },
          uColor: { value: new THREE.Color() },
          uHot: { value: new THREE.Color() },
        },
      }),
    [],
  )
  const glowGeometry = useMemo(() => new THREE.PlaneGeometry(1, 1), [])
  const glowMaterial = useMemo(
    () =>
      new THREE.ShaderMaterial({
        vertexShader: GLOW_VERTEX,
        fragmentShader: GLOW_FRAGMENT,
        transparent: true,
        depthWrite: false,
        depthTest: false,
        blending: THREE.AdditiveBlending,
        uniforms: {
          uGlow: { value: 0.5 },
          uLevel: { value: 0 },
          uPulse: { value: 0 },
          uSettle: { value: 0 },
          uColor: { value: new THREE.Color() },
          uHot: { value: new THREE.Color() },
        },
      }),
    [],
  )

  // Released with the scene: buffers and programs do not outlive it.
  useEffect(
    () => () => {
      geometry.dispose()
      material.dispose()
      glowGeometry.dispose()
      glowMaterial.dispose()
    },
    [geometry, material, glowGeometry, glowMaterial],
  )

  useFrame(() => {
    const u = material.uniforms
    u.uTime.value = drive.time
    u.uLevel.value = drive.level
    u.uExpand.value = drive.expand
    u.uSpin.value = drive.spin
    u.uInflow.value = drive.inflow
    u.uOrder.value = drive.order
    u.uWave.value = drive.wave
    u.uReact.value = drive.react
    u.uGlow.value = drive.glow
    u.uSettle.value = drive.settle
    u.uPulse.value = drive.pulse
    u.uRadiusPx.value = drive.radiusPx
    ;(u.uColor.value as THREE.Color).copy(drive.color)
    ;(u.uHot.value as THREE.Color).copy(drive.hot)
    geometry.setDrawRange(0, Math.min(MAX, Math.max(0, Math.round(drive.count))))
    const g = glowMaterial.uniforms
    g.uGlow.value = drive.glow
    g.uLevel.value = drive.level
    g.uPulse.value = drive.pulse
    g.uSettle.value = drive.settle
    ;(g.uColor.value as THREE.Color).copy(drive.color)
    ;(g.uHot.value as THREE.Color).copy(drive.hot)
  })

  return (
    <>
      <mesh geometry={glowGeometry} material={glowMaterial} scale={3.2} renderOrder={0} frustumCulled={false} />
      <points geometry={geometry} material={material} renderOrder={1} frustumCulled={false} />
    </>
  )
}
