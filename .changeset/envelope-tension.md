---
'@kidlib/web-audio': minor
---

**Breaking:** `EnvelopePoint` has a `tension` instead of a `curve`. It bends the segment to the next point, -100 to 100: 0 (the default) is a straight line, positive eases into the next point, negative starts slow. It works on every SamplePlayer envelope; pitch, filter, pan and loopEnd used to play as straight lines whatever their curve.

To migrate, use no tension for `linear`, `tension: 4` for an amp `exponential`, and two points close together for `step`. A leftover `curve` is ignored.

The default amp envelope uses tension 4, so its attack starts at zero and no longer jumps at the end. Its decay and release use the same curve, so fades to zero stay louder for longer than before.

New `sampleEnvelopeShape(points, steps?)` returns points along a shape as the SamplePlayer plays it, for drawing envelope editors.
