---
'@kidlib/web-audio': minor
---

SamplePlayer `loopLengthGlide` and `loopPositionGlide` now apply to all pitch loops (quantized or unquantized), crossing from a time loop into a pitch loop glides smoothly from the previous loop length, and the `loopEnd` envelope applies on top of the glided base length without being lagged by `loopLengthGlide`.
