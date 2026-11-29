---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains alongside the playhead: `setGrainMix()` / `grainMix` (0–1, default 0 = off; an equal-power crossfade from the playhead alone to grains alone), `setMaxGrainCount()` / `maxGrainCount` (1–8 grains sounding at once, default 8), `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms) and `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1 = each grain starts at a random point within ±50 ms of the playhead, a range capped at half the loop window or trim range). Each grain is Hann-windowed with random start, detune and pan; grains are scaled by `1 / sqrt(expected overlap)`, worked out from the settings (`min(maxGrainCount, density × size)`, at least 1), gliding when the mix or overlap changes mid-note.
