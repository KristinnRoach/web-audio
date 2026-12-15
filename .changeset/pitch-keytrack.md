---
'@kidlib/web-audio': minor
---

Breaking: SamplePlayer `setPitchEnabled(boolean)` is replaced by `setPitchKeytrack(depth)` (-1 to 1, default 1) and the `pitchKeytrack` param. 1 tracks the keyboard as before, 0 plays every note at the sample's own pitch, and -1 inverts. Transpose and fine tune now also apply at 0, which pitch off ignored.
