---
'@kidlib/web-audio': patch
---

Delay time changes now use a 200 ms smoothing time constant at every sample rate. Previously, smoothing took less time at higher sample rates.

The SamplePlayer refactor shares DSP code across worklets and clarifies playback terminology. SamplePlayer playback and its public API are unchanged.
