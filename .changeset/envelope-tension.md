---
'@kidlib/web-audio': minor
---

**Breaking:** `EnvelopePoint` has a `tension` instead of a `curve`. It bends the segment to the next point, -100 to 100: 0 (the default) is a straight line, positive eases into the next point, negative starts slow. It works on every SamplePlayer envelope; pitch, filter, pan and loopEnd used to play as straight lines whatever their curve.

To migrate, use no tension for `linear`, `tension: 4` for an amp `exponential`, and two points close together for `step`. A leftover `curve` is ignored.

The default amp and filter envelopes use tension 4. The amp attack starts at zero and no longer jumps at the end, and fades to zero stay louder for longer than before. The filter opens and closes faster at first, where it used to move in straight lines.

New `sampleEnvelopeShape(points, steps?)` returns points along a shape as the SamplePlayer plays it, for drawing envelope editors.
