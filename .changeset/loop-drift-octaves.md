---
'@kidlib/web-audio': patch
---

SamplePlayer loop drift now varies the loop length in octaves: up to ±2 semitones on pitch loops and ±1 octave on longer loops at `loopDurationDrift` 1 (default now 0.1). Pan drift rolls its own random pan within ± the drift amount instead of following the loop length change. The `loopDurationDrift` default now applies without `applyParams`, and a drift amount set before `init()` is kept.
