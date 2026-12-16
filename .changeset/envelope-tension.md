---
'@kidlib/web-audio': minor
---

The SamplePlayer amp envelope plays `exponential` segments as a tension curve set by an optional point `tension` (-100 to 100, default 4; 0 is linear, positive eases into the next point, negative starts slow). Segments can now start at zero, so amp attacks no longer jump at the end. Decays and releases use the same curve, so fades to zero stay louder for longer than before.

New `sampleEnvelopeShape(points, steps?)` returns points along a shape as the SamplePlayer amp envelope plays it, for drawing envelope editors.
