---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains alongside the playhead: `setGrainMix()` / `grainMix` (0–1, default 0 = off; an equal-power crossfade from the playhead alone to grains alone), `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms) and `setGrainStartRandom()` / `grainStartRandom` (0–1, default 0.1 = each grain starts at a random point within ±50 ms of the playhead, a range capped at half the loop window or trim range). Each grain is Hann-windowed with random start, detune and pan; grains are scaled by `1 / sqrt(expected overlap)`, worked out from the settings (`min(8, density × size)`, at least 1; at most 8 grains sound at once), gliding when the mix or overlap changes mid-note.
