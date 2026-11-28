---
'@kidlib/web-audio': minor
---

SamplePlayer `loopLengthGlide` and `loopPositionGlide` now apply to all pitch loops (quantized or unquantized), and crossing from a time loop into a pitch loop glides smoothly from the previous loop length instead of snapping.
