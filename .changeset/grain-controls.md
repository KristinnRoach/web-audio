---
'@kidlib/web-audio': minor
---

SamplePlayer can layer spawned grains alongside the playhead: `setGrainCount()` / `grainCount` (0–8, default 0 = off), `setGrainSize()` / `grainSize` (10–500 ms, default 100 ms) and `setGrainOffset()` / `grainOffset` (0–1, default 0.1 = ±50 ms around the playhead, capped at half the loop window or trim range). Each grain is Hann-windowed with random offset, detune and pan; output is scaled by `1 / sqrt(1 + grainCount)`, gliding when the count changes mid-note and counting grains that are still fading out.
