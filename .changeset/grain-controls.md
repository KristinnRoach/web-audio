---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains alongside the playhead: `setGrainMix()` / `grainMix` (0–1, default 0 = off; equal-power crossfade from playhead alone to grains alone), `setGrainDensity()` / `grainDensity` (1–100 grains/s, default 20), `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms), `setGrainShape()` / `grainShape` (0.01–1, default 0.5; each Hann fade lasts `shape / 2`, 1 = full Hann) and `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1; 1 = each grain starts at a random point up to ± half the loop window or trim range from the playhead, wrapping inside it). Grains are scaled by `1 / sqrt(expected overlap)`, worked out from the settings (`min(8, density × size)`, at least 1; at most 8 grains sound at once), gliding when the mix or overlap changes mid-note.
