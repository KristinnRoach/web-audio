---
'@kidlib/web-audio': patch
---

Clarify internal SamplePlayer names for playback regions, the playhead, the main grain and per-frame mix inputs. Move sample reading, interpolation, envelopes, keytracking, period stretch and smoothing into shared worklet DSP modules. Playback behavior and the public API are unchanged.
