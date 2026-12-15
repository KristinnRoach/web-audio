---
'@kidlib/web-audio': minor
---

SamplePlayer adds an experimental `setPlayheadRateMultiplier()` / `speed` param (0–2, default 1) that scales how fast playback moves through the sample. With timestretch on, pitch stays the same; with it off, pitch follows like tape. 0 freezes playback.
