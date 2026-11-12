# Audio credits

Both music tracks are by **Kevin MacLeod** (incompetech.com), licensed
**Creative Commons Attribution 4.0**. Free to use commercially — including in a
monetised YouTube video — provided the attribution below appears somewhere the
audience can see it (a description box is fine).

| File | Track | Used for |
|---|---|---|
| `ambient.mp3` | *Ossuary 6 – Air* | Low bed looping under the interface |
| `work.mp3` | *Mechanolith* | Rises while a tool is running |

## Attribution to paste into a video description

```
Music by Kevin MacLeod (incompetech.com)
  "Ossuary 6 - Air"   — Licensed under Creative Commons: By Attribution 4.0
  "Mechanolith"       — Licensed under Creative Commons: By Attribution 4.0
http://creativecommons.org/licenses/by/4.0/
```

## The spoken intro

`intro-morning.wav`, `intro-afternoon.wav` and `intro-evening.wav` were generated
on this project's own PC by the same engine that speaks every other line:
Kokoro-82M (Apache-2.0), revision `1939ad2a8e416c0acfeecc08a694d14ef25f2231`,
full-precision model, speaker `bm_george`, speed 0.95, with the text
"Good <part of day>, sir. JARVIS systems are online."

The `say-*.wav` files are his five replies to being called ("Yes, sir?", "Sir?",
"At your service, sir.", "Standing by.", "Awake, sir."), made the same way.

## `boot-music.mp3`: not used, not packaged

Earlier versions of this file credited `boot-music.mp3` as *Impact Prelude*. That
is wrong for the file in this repository: it is a 16.8-second clip with speech
through most of it ("Allow me to introduce myself. I am JARVIS, a virtual
artificial intelligence… importing all preferences from home interface. Systems
are now fully operational."), which matches the film character's dialogue. Its
source and licence are unknown. The app no longer plays it, and
`electron-builder.yml` keeps it out of the package.

## Why not the actual Iron Man score

Disney/Marvel run one of the most aggressive Content ID operations on YouTube.
Real film score or JARVIS dialogue in an upload means a near-certain claim,
demonetisation, or a strike — on a video whose whole point is to be seen. These
tracks are in the same register and cost you a line of text instead.

## Replacing them

Drop in any MP3 with the same filename and it takes over — nothing in the code
references the track names. Other sources worth a look: incompetech.com (same
licence), Pixabay Music (CC0, no attribution at all), and the YouTube Audio
Library.

The short interface sounds — wake pips, tool ticks, the completion chime — are
not files. They're synthesised in Web Audio in `src/lib/sfx.ts`, so there's
nothing to download and nothing to credit. Drop `wake.mp3`, `listen.mp3`,
`tool.mp3`, `done.mp3` or `error.mp3` in here to override any of them.
