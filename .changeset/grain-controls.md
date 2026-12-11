---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains alongside the playhead:

- `setGrainMix()` / `grainMix` (0–1, default 0 = off): equal-power crossfade from playhead alone to grains alone.
- `setGrainDensity()` / `grainDensity` (1–100 grains/s, default 20).
- `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms).
- `setGrainShape()` / `grainShape` (0.01–1, default 0.5): each Hann fade lasts `shape / 2`, 1 = full Hann.
- `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1): 1 = each grain starts at a random point up to ± half the loop window or trim range from the playhead, wrapping inside it.
- `setGrainLoop()` / `grainLoop` (off by default): a spawned grain that starts while the voice loops wraps or turns inside that loop window, with a short fade at each edge that reads past it, as the playhead's loop fades do.
- `setGrainPitch()` / `grainPitch` (-24–24 semitones, default 0), `setGrainDetune()` / `grainDetune` (0–50 cents, default 12) and `setGrainSpread()` / `grainSpread` (0–1 pan, default 0.7).

Grains are scaled by `1 / sqrt(expected overlap)`, worked out from the settings (`min(8, density × size)`, at least 1; at most 8 grains sound at once), and by the power the grain fades and pan spread take away, so grains alone match the playhead's level. The level glides when the mix or overlap changes mid-note.

With position tracking on, SamplePlayer emits `voice:grains` (`voiceId`, `midiNote`, `grains`: each spawned grain's `position` and spawn `start` as fractions of the sample, window `gain`, `pan` offset and `detuneCents`) at ~60 Hz while a voice has spawned grains, then one empty report. With grain loop on, `start` is still the spawn position, so a start-to-position span can cross the loop window.
