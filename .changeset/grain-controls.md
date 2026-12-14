---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains over normal playback.

- `setGrainMix()` / `grainMix` (0–1, default 0 = off): equal-power crossfade from normal playback to spawned grains alone.
- `setGrainDensity()` / `grainDensity` (1–100 grains/s, default 20).
- `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms).
- `setGrainShape()` / `grainShape` (0.01–1, default 0.5): each Hann fade lasts `shape / 2`, 1 = full Hann.
- `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1): 0 adds no offset from the playhead. At 1 the random offset can reach half the loop or trim length in either direction. Starts wrap inside the region.
- `setGrainLoop()` / `grainLoop` (off by default): grains spawned during a loop wrap or turn within that region, with a short fade at each edge.
- `setGrainPitch()` / `grainPitch` (-24–24 semitones, default 0), `setGrainDetune()` / `grainDetune` (0–50 cents, default 12) and `setGrainSpread()` / `grainSpread` (0–1 pan, default 0.7).

SamplePlayer scales spawned grains to keep their combined level close to normal playback. It estimates overlap from density and grain size (1–8 grains), accounts for fades and pan spread, and smooths level changes during a note.

With position tracking on, SamplePlayer emits `voice:grains` at about 60 Hz while a voice has spawned grains, then sends one empty report. Each report includes `voiceId`, `midiNote` and `grains`. Each grain has a `position` and `start` as fractions of the sample, window `gain`, `pan` offset and `detuneCents`. When a grain loops, `start` stays at the spawn position.
