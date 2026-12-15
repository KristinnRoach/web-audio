---
'@kidlib/web-audio': minor
---

SamplePlayer envelopes play `exponential` segments as a tension curve set by an optional point `tension` (0 is linear, positive eases into the next point, negative starts slow). Segments can now start at zero and cross it, so amp attacks no longer jump at the end.

New `sampleEnvelopeShape(points, steps?)` returns points along a shape as the SamplePlayer plays it, for drawing envelope editors.
